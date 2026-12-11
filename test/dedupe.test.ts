import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { ThreadDetail, ThreadPage } from "../shared/api";
import { handleInbound } from "../workers/email/inbound";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { eml, inbound, makeMailbox } from "./helpers";

const BASE = "http://localhost";
const call = (path: string) => exports.default.fetch(new Request(`${BASE}${path}`));
const get = async <T>(path: string) => (await call(path)).json<T>();

async function deliver(mb: { address: string }, opts: Omit<Parameters<typeof eml>[0], "to">) {
	const { message } = inbound(eml({ to: mb.address, ...opts }), mb.address);
	await handleInbound(message, env);
}

async function deliverRaw(mb: { address: string }, raw: string) {
	const { message } = inbound(raw, mb.address);
	await handleInbound(message, env);
}

describe("message identity", () => {
	it("skips a redelivery but keeps a distinct message that reuses the Message-ID", async () => {
		const mb = await makeMailbox();
		const first = eml({ to: mb.address, messageId: "same@sender.test", subject: "First", text: "one" });
		await deliverRaw(mb, first);
		// The same bytes again: Email Routing redelivered it.
		await deliverRaw(mb, first);
		// A different message with a reused Message-ID is not a redelivery.
		await deliver(mb, { messageId: "same@sender.test", subject: "Second", text: "two" });

		const page = await get<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=INBOX`);
		expect(page.threads).toHaveLength(2);
		const firstThread = page.threads.find((thread) => thread.subject === "First")!;
		const firstDetail = await get<ThreadDetail>(`/api/mailboxes/${mb.id}/threads/${firstThread.id}`);
		expect(firstDetail.messages.map((m) => [m.subject, m.messageId])).toEqual([["First", "same@sender.test"]]);
		const secondThread = page.threads.find((thread) => thread.subject === "Second")!;
		const secondDetail = await get<ThreadDetail>(`/api/mailboxes/${mb.id}/threads/${secondThread.id}`);
		expect(secondDetail.messages.map((m) => [m.subject, m.messageId])).toEqual([["Second", "same@sender.test"]]);
	});

	it("stores a distinct message with a reused Message-ID when the stored row has no hash", async () => {
		const mb = await makeMailbox();
		await deliver(mb, { messageId: "legacy@sender.test", subject: "Old", text: "one" });
		// A row written before content hashes existed has NULL, which is unknown.
		await runInDurableObject(getMailbox(env, mb.id), (_instance, state) => {
			state.storage.sql.exec("UPDATE messages SET content_hash = NULL WHERE message_id = ?", "legacy@sender.test");
		});
		await deliver(mb, { messageId: "legacy@sender.test", subject: "New", text: "two" });

		const page = await get<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=INBOX`);
		expect(page.threads.map((thread) => thread.subject).sort()).toEqual(["New", "Old"]);
	});

	it("skips a redelivery of a message with no Message-ID", async () => {
		const mb = await makeMailbox();
		const raw = eml({ to: mb.address, subject: "No id", text: "same bytes" });
		await deliverRaw(mb, raw);
		await deliverRaw(mb, raw);
		const page = await get<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=INBOX`);
		expect(page.threads).toHaveLength(1);
		const detail = await get<ThreadDetail>(`/api/mailboxes/${mb.id}/threads/${page.threads[0]!.id}`);
		expect(detail.messages).toHaveLength(1);
	});
});
