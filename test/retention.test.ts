import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { AuditEntry, MailboxSettings, MailboxUsage, RetentionPreview, RetentionRunResult, ThreadDetail, ThreadPage } from "../shared/api";
import { DEFAULT_RETENTION, DEFAULT_VACATION } from "../shared/api";
import { api } from "../workers/api";
import { handleInbound } from "../workers/email/inbound";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { eml, inbound, makeMailbox } from "./helpers";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => api.fetch(new Request(`${BASE}${path}`, init), env);
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();

const DAY = 24 * 60 * 60 * 1000;

async function setup() {
	const mb = await makeMailbox();
	const apiPath = `/api/mailboxes/${mb.id}`;
	const deliver = async (subject: string) => {
		const { message } = inbound(eml({ to: mb.address, from: "Client <client@sender.test>", subject, messageId: `${subject}@x.test` }), mb.address);
		await handleInbound(message, env);
	};
	/** Moves a conversation's last activity into the past, as if it had been sitting there. */
	const age = (subject: string, days: number) =>
		runInDurableObject(getMailbox(env, mb.id), (_instance, state) => {
			state.storage.sql.exec("UPDATE threads SET last_message_at = ? WHERE subject = ?", Date.now() - days * DAY, subject);
		});
	const thread = async (subject: string, label = "ALL") => {
		const page = await get<ThreadPage>(`${apiPath}/threads?label=${label}`);
		const found = page.threads.find((t) => t.subject === subject);
		if (!found) throw new Error(`No conversation ${subject}`);
		return found;
	};
	const policy = (retention: Partial<MailboxSettings["retention"]>) =>
		send(`${apiPath}/settings`, { retention: { ...DEFAULT_RETENTION, enabled: true, ...retention } }, "PATCH");
	return { mb, apiPath, deliver, age, thread, policy };
}

describe("retention", () => {
	it("previews and archives old conversations, leaving starred mail alone", async () => {
		const { apiPath, deliver, age, thread, policy } = await setup();
		await deliver("Old inbox");
		await deliver("Old starred");
		await deliver("Fresh");
		await age("Old inbox", 400);
		await age("Old starred", 500);
		const starred = await thread("Old starred");
		expect((await send(`${apiPath}/threads/modify`, { threadIds: [starred.id], addLabelIds: ["STARRED"] })).status).toBe(200);

		expect((await policy({ archiveAfterDays: 365 })).status).toBe(200);
		const preview = await (await send(`${apiPath}/retention/preview`, { archiveAfterDays: 365, trashAfterDays: null, keepStarred: true })).json<RetentionPreview>();
		expect(preview).toMatchObject({
			archive: { conversations: 1, messages: 1 },
			trash: { conversations: 0, messages: 0, bytes: 0 },
			subjects: ["Old inbox"],
			truncated: false,
		});

		const run = await (await send(`${apiPath}/retention/run`, {})).json<RetentionRunResult>();
		expect(run).toEqual({ archived: 1, trashed: 0, more: false });

		const oldInbox = await get<ThreadDetail>(`${apiPath}/threads/${(await thread("Old inbox")).id}`);
		expect(oldInbox.thread.labelIds).not.toContain("INBOX");
		expect(oldInbox.thread.labelIds).not.toContain("TRASH");
		// Starred and recent conversations stay in the Inbox.
		expect((await thread("Old starred")).labelIds).toContain("INBOX");
		expect((await thread("Fresh")).labelIds).toContain("INBOX");

		const audit = await get<AuditEntry[]>("/api/admin/audit?action=mailbox.retention&limit=10");
		expect(audit[0]).toMatchObject({ action: "mailbox.retention", target: apiPath.split("/").at(-1), detail: { archived: 1, trashed: 0 } });
	});

	it("moves old conversations to Trash, which the ordinary 30-day purge empties", async () => {
		const { apiPath, deliver, age, thread, policy } = await setup();
		await deliver("Ancient");
		await deliver("Recent");
		await age("Ancient", 800);
		expect((await policy({ trashAfterDays: 730 })).status).toBe(200);

		const preview = await (await send(`${apiPath}/retention/preview`, { archiveAfterDays: null, trashAfterDays: 730, keepStarred: true })).json<RetentionPreview>();
		expect(preview.trash.conversations).toBe(1);
		expect(preview.trash.bytes).toBeGreaterThan(0);

		expect(await (await send(`${apiPath}/retention/run`, {})).json<RetentionRunResult>()).toEqual({ archived: 0, trashed: 1, more: false });
		const trashed = await get<ThreadDetail>(`${apiPath}/threads/${(await thread("Ancient", "TRASH")).id}`);
		expect(trashed.thread.labelIds).toEqual(expect.arrayContaining(["TRASH"]));
		expect(trashed.thread.labelIds).not.toContain("INBOX");
		expect((await thread("Recent")).labelIds).toContain("INBOX");
	});

	it("runs on the alarm once a day, not the moment the policy is saved", async () => {
		const { mb, deliver, age, thread, policy } = await setup();
		await deliver("Daily cleanup");
		await age("Daily cleanup", 400);
		expect((await policy({ archiveAfterDays: 365 })).status).toBe(200);
		// Saving only schedules the daily pass; the conversation is still in the Inbox.
		expect((await thread("Daily cleanup")).labelIds).toContain("INBOX");

		// Pretend a day has passed, then let the alarm run.
		await runInDurableObject(getMailbox(env, mb.id), (_instance, state) => {
			state.storage.sql.exec("UPDATE settings SET value = '0' WHERE key = 'retention_last_run'");
		});
		await runDurableObjectAlarm(getMailbox(env, mb.id));
		expect((await thread("Daily cleanup")).labelIds).not.toContain("INBOX");
	});

	it("refuses a policy with no age, or a delete age before the archive age", async () => {
		const { policy } = await setup();
		expect((await policy({ archiveAfterDays: null, trashAfterDays: null })).status).toBe(400);
		expect((await policy({ archiveAfterDays: 730, trashAfterDays: 365 })).status).toBe(400);
		expect((await policy({ archiveAfterDays: 29 })).status).toBe(400);
	});

	it("reports snapshot storage alongside the mailbox's own usage", async () => {
		const { apiPath } = await setup();
		const usage = await get<MailboxUsage>(`${apiPath}/usage`);
		expect(usage).toMatchObject({ snapshotCount: 0, snapshotBytes: 0 });
		expect(usage.databaseLimitBytes).toBeGreaterThan(0);
	});

	it("starts with retention off and every threshold empty", async () => {
		const { apiPath } = await setup();
		const settings = await get<MailboxSettings>(`${apiPath}/settings`);
		expect(settings.retention).toEqual(DEFAULT_RETENTION);
		expect(settings.vacation).toEqual(DEFAULT_VACATION);
	});
});
