import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { BlockedSender, ThreadDetail, ThreadPage } from "../shared/api";
import { handleInbound } from "../workers/email/inbound";
import { eml, inbound, makeMailbox } from "./helpers";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();

const FAILED = ["Authentication-Results: mx.cloudflare.net; spf=fail; dkim=none; dmarc=fail"];
const PASSED = ["Authentication-Results: mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass"];

async function setup() {
	const mb = await makeMailbox();
	const api = `/api/mailboxes/${mb.id}`;
	const deliver = async (opts: Omit<Parameters<typeof eml>[0], "to">) => {
		const { message } = inbound(eml({ to: mb.address, ...opts }), mb.address);
		await handleInbound(message, env);
	};
	const subjects = async (label: string) => (await get<ThreadPage>(`${api}/threads?label=${label}`)).threads.map((t) => t.subject).sort();
	const detail = async (subject: string, label = "ALL") => {
		const thread = (await get<ThreadPage>(`${api}/threads?label=${label}`)).threads.find((t) => t.subject === subject)!;
		return get<ThreadDetail>(`${api}/threads/${thread.id}`);
	};
	return { mb, api, deliver, subjects, detail };
}

describe("spam signals", () => {
	it("sends mail that fails authentication to Spam and explains why", async () => {
		const { deliver, subjects, detail } = await setup();
		await deliver({ subject: "Phish", messageId: "sp1@x.test", extraHeaders: FAILED });
		await deliver({ subject: "Real", messageId: "sp2@x.test", extraHeaders: PASSED });

		expect(await subjects("INBOX")).toEqual(["Real"]);
		expect(await subjects("SPAM")).toEqual(["Phish"]);
		const { messages } = await detail("Phish", "SPAM");
		expect(messages[0]!.spamSignals).toMatchObject({ blocked: false, authentication: true });
		expect(messages[0]!.spamSignals!.reasons.join(" ")).toMatch(/DMARC fail/);
		expect((await detail("Real")).messages[0]!.spamSignals).toBeNull();
	});

	it("can be turned off, while still warning about the message", async () => {
		const { api, deliver, subjects } = await setup();
		await send(`${api}/settings`, { spamFilter: false }, "PATCH");
		await deliver({ subject: "Unverified", messageId: "sp3@x.test", extraHeaders: FAILED });
		expect(await subjects("INBOX")).toEqual(["Unverified"]);
		expect(await subjects("SPAM")).toEqual([]);
	});

	it("files mail from a blocked address or domain as Spam, and unblocks again", async () => {
		const { api, deliver, subjects } = await setup();
		const blocked = await send(`${api}/blocked-senders`, { value: "junk@sender.test" });
		expect(blocked.status).toBe(201);
		const sender = await blocked.json<BlockedSender>();
		expect(sender).toMatchObject({ kind: "address", value: "junk@sender.test" });

		await deliver({ subject: "Junk", messageId: "sp4@x.test", from: "Junk <junk@sender.test>" });
		expect(await subjects("SPAM")).toEqual(["Junk"]);

		// Whole domain.
		expect((await send(`${api}/blocked-senders`, { value: "@bulk.test" })).status).toBe(201);
		await deliver({ subject: "Bulk", messageId: "sp5@x.test", from: "Promo <promo@bulk.test>" });
		expect(await subjects("SPAM")).toEqual(["Bulk", "Junk"]);

		// Unblock the address: later mail from it is welcome again.
		expect((await call(`${api}/blocked-senders/${sender.id}`, { method: "DELETE" })).status).toBe(204);
		await deliver({ subject: "Apology", messageId: "sp6@x.test", from: "Junk <junk@sender.test>" });
		expect(await subjects("INBOX")).toContain("Apology");
	});

	it("validates blocked senders and lists them", async () => {
		const { api } = await setup();
		expect((await send(`${api}/blocked-senders`, { value: "not a domain!" })).status).toBe(400);
		await send(`${api}/blocked-senders`, { value: "someone@example.test" });
		const list = await get<BlockedSender[]>(`${api}/blocked-senders`);
		expect(list.map((b) => [b.kind, b.value])).toEqual([["address", "someone@example.test"]]);
	});
});
