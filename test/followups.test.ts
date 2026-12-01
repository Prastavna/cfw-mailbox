import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { Mailbox, ThreadPage } from "../shared/api";
import type { FollowUp, FollowUpsSettings, FollowUpStatus } from "../shared/extensions";
import { handleInbound } from "../workers/email/inbound";
import { eml, inbound, makeMailbox } from "./helpers";

const BASE = "http://localhost";
const DAY = 24 * 60 * 60 * 1000;
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const json = async <T>(path: string, init?: RequestInit) => (await call(path, init)).json<T>();
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function deliver(mailbox: Mailbox, opts: Omit<Parameters<typeof eml>[0], "to">) {
	const { message, rejected } = inbound(eml({ to: mailbox.address, ...opts }), mailbox.address);
	await handleInbound(message, env);
	expect(rejected).toEqual([]);
}

async function firstThread(mailbox: Mailbox) {
	const page = await json<ThreadPage>(`/api/mailboxes/${mailbox.id}/threads?label=INBOX`);
	return page.threads[0]!.id;
}

async function reminder(mailbox: Mailbox, threadId: string, draftId = "draft-1", dueAt = Date.now() + 2 * DAY) {
	const res = await send("/api/extensions/followups", { mailboxId: mailbox.id, threadId, draftId, dueAt });
	expect(res.status).toBe(201);
	return res.json<FollowUp>();
}

const status = (mailbox: Mailbox) => json<FollowUpStatus[]>(`/api/extensions/followups/status?mailboxId=${mailbox.id}`);

beforeEach(async () => {
	await send("/api/extensions/followups", { enabled: false, followUps: [] }, "PUT");
});

describe("follow-ups", () => {
	it("stores a reminder for a conversation and shows it as waiting", async () => {
		const mb = await makeMailbox();
		await deliver(mb, { subject: "Q3 numbers", messageId: "n1@sender.test", text: "Can you send the Q3 numbers?" });
		const threadId = await firstThread(mb);
		const saved = await reminder(mb, threadId);

		expect(saved).toMatchObject({ mailboxId: mb.id, threadId, draftId: "draft-1" });
		expect(saved.id).toBeTruthy();

		const rows = await status(mb);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ id: saved.id, subject: "Q3 numbers", replied: false });
	});

	it("marks it answered when someone else replies after it was set", async () => {
		const mb = await makeMailbox();
		await deliver(mb, { subject: "Q3 numbers", messageId: "n1@sender.test", text: "Can you send the Q3 numbers?" });
		const threadId = await firstThread(mb);
		await reminder(mb, threadId);

		await deliver(mb, { subject: "Re: Q3 numbers", messageId: "n2@sender.test", inReplyTo: "n1@sender.test", text: "Following up." });
		expect((await status(mb))[0]).toMatchObject({ replied: true });
	});

	it("does not count your own message as a reply", async () => {
		const mb = await makeMailbox();
		await deliver(mb, { subject: "Q3 numbers", messageId: "n1@sender.test", text: "Can you send the Q3 numbers?" });
		const threadId = await firstThread(mb);
		await reminder(mb, threadId);
		// A message from the mailbox itself belongs to the conversation but isn't an answer.
		await deliver(mb, { from: mb.address, subject: "Re: Q3 numbers", messageId: "mine@sender.test", inReplyTo: "n1@sender.test", text: "On it." });
		expect((await status(mb))[0]).toMatchObject({ replied: false });
	});

	it("keeps reminders out of mailboxes the user can't read", async () => {
		const res = await send("/api/extensions/followups", { mailboxId: "not-a-mailbox", threadId: "t", draftId: "d", dueAt: Date.now() + DAY });
		expect(res.status).toBe(404);
	});

	it("moves a reminder later and marks it done", async () => {
		const mb = await makeMailbox();
		await deliver(mb, { subject: "Q3 numbers", messageId: "n1@sender.test", text: "Numbers?" });
		const saved = await reminder(mb, await firstThread(mb));

		const later = Date.now() + 5 * DAY;
		const moved = await send(`/api/extensions/followups/${saved.id}`, { dueAt: later }, "PATCH");
		expect(moved.status).toBe(200);
		expect(((await moved.json()) as FollowUpsSettings).followUps[0]!.dueAt).toBe(later);

		const removed = await call(`/api/extensions/followups/${saved.id}`, { method: "DELETE" });
		expect(removed.status).toBe(200);
		expect(((await removed.json()) as FollowUpsSettings).followUps).toEqual([]);
	});

	it("takes the reminder with the send when it's undone", async () => {
		const mb = await makeMailbox();
		await deliver(mb, { subject: "Q3 numbers", messageId: "n1@sender.test", text: "Numbers?" });
		await reminder(mb, await firstThread(mb), "draft-to-undo");

		await call("/api/extensions/followups/draft/draft-to-undo", { method: "DELETE" });
		expect(((await json<FollowUpsSettings>("/api/extensions/followups")).followUps)).toEqual([]);
	});
});
