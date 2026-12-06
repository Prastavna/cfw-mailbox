import { env, exports } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MailMerge, MailMergeSummary, ThreadPage } from "../shared/api";
import { transport } from "../workers/email/outbound";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { makeMailbox } from "./helpers";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();

let outbox: EmailMessageBuilder[] = [];
const realSend = transport.send;
beforeEach(() => {
	outbox = [];
	transport.send = async (_env, message) => {
		outbox.push(message);
		return { messageId: `<merge-${outbox.length}@cfw.test>` };
	};
});
afterEach(() => {
	transport.send = realSend;
});

async function setup() {
	const mb = await makeMailbox();
	const api = `/api/mailboxes/${mb.id}`;
	const people = Array.from({ length: 12 }, (_, i) => ({
		name: i === 0 ? "Ada Lovelace" : i === 1 ? "Eve <script>" : `Person ${i}`,
		address: `person${i}@else.test`,
	}));
	await send(`${api}/address-book`, { name: "Ada Lovelace", emails: ["person0@else.test"], company: "Analytical Engines" });
	const create = (body: object) => send(`${api}/mail-merges`, body);
	const detail = (id: string) => get<MailMerge>(`${api}/mail-merges/${id}`);
	/** Runs alarms until the merge stops saying "running". */
	const finish = async (id: string) => {
		const stub = getMailbox(env, mb.id);
		for (let i = 0; i < 10; i++) {
			const merge = await detail(id);
			if (merge.status !== "running") return merge;
			await runDurableObjectAlarm(stub);
		}
		return detail(id);
	};
	return { mb, api, people, create, detail, finish };
}

describe("mail merge", () => {
	it("sends a personalized message per recipient, a few at a time", async () => {
		const { api, people, create, finish } = await setup();
		const res = await create({
			subject: "Hello {{first}}",
			html: "<p>Dear {{name}} at {{company}}, we wrote to {{email}}.</p>",
			recipients: people,
		});
		expect(res.status, await res.clone().text()).toBe(201);
		const started = await res.json<MailMerge>();
		// Creating a merge does not send a batch itself; the paced alarm does.
		expect(started).toMatchObject({ total: 12, sent: 0, pending: 12, status: "running" });
		expect(outbox).toHaveLength(0);

		const finished = await finish(started.id);
		expect(finished).toMatchObject({ total: 12, sent: 12, pending: 0, sending: 0, failed: 0, status: "done" });
		expect(finished.recipients.every((r) => r.status === "sent")).toBe(true);
		expect(outbox).toHaveLength(12);

		const first = outbox.find((m) => (m.to as { email: string }[])[0]?.email === "person0@else.test")!;
		expect(first.subject).toBe("Hello Ada");
		expect(first.html).toContain("Dear Ada Lovelace at Analytical Engines, we wrote to person0@else.test.");
		const second = outbox.find((m) => (m.to as { email: string }[])[0]?.email === "person1@else.test")!;
		expect(second.html).toContain("&lt;script&gt;");
		expect(second.html).not.toContain("<script>");

		// Every copy is its own conversation in Sent.
		const sent = (await get<ThreadPage>(`${api}/threads?label=SENT`)).threads;
		expect(sent).toHaveLength(12);
		expect(sent.every((t) => t.participants.length === 1)).toBe(true);
		expect((await get<MailMergeSummary[]>(`${api}/mail-merges`))[0]).toMatchObject({ id: started.id, sent: 12, status: "done" });
	});

	it("schedules the first batch immediately and paces the rest", async () => {
		const { mb, people, create } = await setup();
		const started = await (await create({ subject: "Hi", html: "<p>Hello</p>", recipients: people })).json<MailMerge>();
		expect(started.sent).toBe(0);

		const first = await runInDurableObject(getMailbox(env, mb.id), (_instance, state) => state.storage.getAlarm());
		expect(first).not.toBeNull();
		expect(first! - Date.now()).toBeLessThan(5_000);

		await runDurableObjectAlarm(getMailbox(env, mb.id));
		expect((await get<MailMerge>(`/api/mailboxes/${mb.id}/mail-merges/${started.id}`)).sent).toBe(5);
		const next = await runInDurableObject(getMailbox(env, mb.id), (_instance, state) => state.storage.getAlarm());
		expect(next! - Date.now()).toBeGreaterThan(20_000);
	});

	it("cancels the rest of a merge without touching what has gone", async () => {
		const { mb, api, people, create, detail } = await setup();
		const started = await (await create({ subject: "Hi {{name}}", html: "<p>Hello</p>", recipients: people })).json<MailMerge>();
		expect(started.sent).toBe(0);
		await runDurableObjectAlarm(getMailbox(env, mb.id));
		expect((await detail(started.id)).sent).toBe(5);

		const cancelled = await (await send(`${api}/mail-merges/${started.id}/cancel`, {})).json<MailMerge>();
		expect(cancelled).toMatchObject({ sent: 5, pending: 0, cancelled: 7, status: "cancelled" });
		expect(cancelled.recipients.filter((r) => r.status === "cancelled")).toHaveLength(7);

		await runDurableObjectAlarm(getMailbox(env, mb.id));
		expect(outbox).toHaveLength(5);
		expect((await detail(started.id)).sent).toBe(5);
	});

	it("validates addresses, limits and the From line", async () => {
		const { people, create } = await setup();
		expect((await create({ subject: "Hi", html: "<p>x</p>", recipients: [] })).status).toBe(400);
		expect((await create({ subject: "", html: "<p>x</p>", recipients: people.slice(0, 1) })).status).toBe(400);
		expect((await create({ subject: "Hi", html: "", recipients: people.slice(0, 1) })).status).toBe(400);
		expect((await create({ subject: "Hi", html: "<p>x</p>", recipients: [{ name: "", address: "not-an-address" }] })).status).toBe(400);
		expect((await create({ subject: "Hi", html: "<p>x</p>", recipients: people, from: "someone@else.test" })).status).toBe(400);
		const many = Array.from({ length: 501 }, (_, i) => ({ name: "", address: `p${i}@many.test` }));
		expect((await create({ subject: "Hi", html: "<p>x</p>", recipients: many })).status).toBe(400);
	});
});
