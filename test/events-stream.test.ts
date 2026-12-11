import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { CreateApiTokenResponse, Mailbox } from "../shared/api";
import { handleInbound } from "../workers/email/inbound";
import { eml, inbound, makeMailbox } from "./helpers";

const BASE = "http://localhost";
const ADMIN = env.ADMIN_EMAILS.split(",")[0]!;

const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown) =>
	call(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function deliverMail(mailbox: Mailbox, subject: string) {
	const { message, rejected } = inbound(eml({ to: mailbox.address, subject, text: `Body of ${subject}` }), mailbox.address);
	await handleInbound(message, env);
	expect(rejected).toEqual([]);
}

async function newToken(scopes: string[], mailboxIds: string[]): Promise<CreateApiTokenResponse> {
	const response = await send("/api/tokens", { name: "Stream token", email: ADMIN, scopes, mailboxIds });
	expect(response.status).toBe(201);
	return response.json<CreateApiTokenResponse>();
}

interface Subscribed {
	status: number;
	body: string;
}

/**
 * Opens the stream, reads until `until` is satisfied (or a timeout), then
 * aborts. A real client would keep it open; tests must not leak the request.
 */
async function subscribe(
	path: string,
	headers: Record<string, string>,
	until: (body: string) => boolean,
): Promise<Subscribed> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 8_000);
	try {
		const response = await call(path, { headers, signal: controller.signal });
		if (response.status !== 200) {
			const body = await response.text();
			controller.abort();
			return { status: response.status, body };
		}
		const reader = response.body!.getReader();
		const decoder = new TextDecoder();
		let body = "";
		try {
			for (;;) {
				const chunk = await reader.read();
				if (chunk.done) break;
				body += decoder.decode(chunk.value, { stream: true });
				if (until(body)) break;
			}
		} catch {
			// The timeout aborted the request, or the stream ended.
		}
		await reader.cancel().catch(() => {});
		return { status: response.status, body };
	} finally {
		clearTimeout(timer);
		controller.abort();
	}
}

describe("the event stream", () => {
	it("replays a received event with an id, event name and JSON payload", async () => {
		const mailbox = await makeMailbox();
		await deliverMail(mailbox, "Live subject");

		const stream = await subscribe(`/api/events?mailbox=${mailbox.id}&since=0`, {}, (body) =>
			body.includes("event: message.received"),
		);
		expect(stream.status).toBe(200);
		expect(stream.body).toContain("event: message.received");
		expect(stream.body).toContain("Live subject");
		const id = /^id: (.+)$/m.exec(stream.body)?.[1];
		expect(id).toBe(`${mailbox.id}:1`);
		const data = /^data: (.+)$/m.exec(stream.body)?.[1];
		expect(JSON.parse(data!)).toMatchObject({ type: "message.received", mailbox: mailbox.id });
	});

	it("resumes after Last-Event-ID without replaying what was already sent", async () => {
		const mailbox = await makeMailbox();
		await deliverMail(mailbox, "First live");
		const first = await subscribe(`/api/events?mailbox=${mailbox.id}&since=0`, {}, (body) =>
			body.includes("event: message.received"),
		);
		const cursor = /^id: (.+)$/m.exec(first.body)?.[1];
		expect(cursor).toBe(`${mailbox.id}:1`);

		await deliverMail(mailbox, "Second live");
		const second = await subscribe(
			`/api/events?mailbox=${mailbox.id}`,
			{ "last-event-id": cursor! },
			(body) => body.includes("event: message.received"),
		);
		expect(second.body).toContain("Second live");
		expect(second.body).not.toContain("First live");
	});

	it("refuses a mailbox the caller can't read, and watches only the ones it can", async () => {
		const mine = await makeMailbox();
		const other = await makeMailbox();
		await deliverMail(mine, "Mine only");
		await deliverMail(other, "Someone else's");
		const token = await newToken(["mail:read"], [mine.id]);

		const denied = await call(`/api/events?mailbox=${other.id}`, {
			headers: { authorization: `Bearer ${token.token}` },
		});
		expect(denied.status).toBe(403);

		const stream = await subscribe(
			"/api/events",
			{ authorization: `Bearer ${token.token}` },
			(body) => body.includes("Mine only"),
		);
		expect(stream.status).toBe(200);
		expect(stream.body).toContain("Mine only");
		expect(stream.body).not.toContain("Someone else's");
	});

	it("rejects a token without mail:read", async () => {
		const mailbox = await makeMailbox();
		const token = await newToken(["mail:organize"], [mailbox.id]);
		const response = await call(`/api/events?mailbox=${mailbox.id}`, {
			headers: { authorization: `Bearer ${token.token}` },
		});
		expect(response.status).toBe(403);
	});

	it("caps how many live streams one identity holds", async () => {
		const mailbox = await makeMailbox();
		const controllers = Array.from({ length: 3 }, () => new AbortController());
		const open = await Promise.all(
			controllers.map((controller) => call(`/api/events?mailbox=${mailbox.id}`, { signal: controller.signal })),
		);
		expect(open.map((response) => response.status)).toEqual([200, 200, 200]);

		const fourth = await call(`/api/events?mailbox=${mailbox.id}`);
		expect(fourth.status).toBe(429);
		for (const controller of controllers) controller.abort();
	});

	it("rejects an invalid cursor", async () => {
		const mailbox = await makeMailbox();
		expect((await call(`/api/events?mailbox=${mailbox.id}&since=nope`)).status).toBe(400);
		expect((await call(`/api/events?mailbox=${mailbox.id}&since=-5`)).status).toBe(400);
	});
});
