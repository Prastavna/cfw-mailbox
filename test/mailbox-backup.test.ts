import { env, exports } from "cloudflare:workers";
import { runDurableObjectAlarm } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { ContactGroupSummary, ImportJob, MailboxBackup, MailboxBackupSettings, MailboxSettings, SavedContact, ThreadPage } from "../shared/api";
import { handleInbound } from "../workers/email/inbound";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { getRegistry } from "../workers/registry/RegistryDO";
import { eml, inbound, makeMailbox } from "./helpers";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();

async function deliver(mb: { address: string }, opts: Omit<Parameters<typeof eml>[0], "to">) {
	const { message } = inbound(eml({ to: mb.address, ...opts }), mb.address);
	await handleInbound(message, env);
}

async function runImport(mb: { id: string }, id: string): Promise<ImportJob> {
	const stub = getMailbox(env, mb.id);
	for (let i = 0; i < 20; i++) {
		const job = await get<ImportJob>(`/api/mailboxes/${mb.id}/imports/${id}`);
		if (job.status !== "queued" && job.status !== "running") return job;
		await runDurableObjectAlarm(stub);
	}
	return get<ImportJob>(`/api/mailboxes/${mb.id}/imports/${id}`);
}

describe("mailbox snapshots", () => {
	it("backs up, restores deleted mail and the organising rules, and audits both", async () => {
		const mailbox = await makeMailbox();
		await deliver(mailbox, { subject: "Keep me", messageId: "keep@x.test", text: "one" });
		await deliver(mailbox, { subject: "Delete me", messageId: "delete@x.test", text: "two" });
		const label = await (await send(`/api/mailboxes/${mailbox.id}/labels`, { name: "Receipts", color: "#3366ff" })).json<{ id: string }>();
		const filter = await (
			await send(`/api/mailboxes/${mailbox.id}/filters`, {
				query: "from:shop@example.test",
				actions: { archive: true, labelId: label.id },
			})
		).json<{ filter: { id: string } }>();
		await send(`/api/mailboxes/${mailbox.id}/filters/${filter.filter.id}`, { enabled: false }, "PATCH");
		await send(`/api/mailboxes/${mailbox.id}/blocked-senders`, { value: "spam@example.test" });
		await send(`/api/mailboxes/${mailbox.id}/settings`, { signature: "Before the snapshot", undoSendSeconds: 10 }, "PATCH");
		await send(`/api/mailboxes/${mailbox.id}/address-book`, {
			name: "Ada",
			emails: ["ada@example.test"],
			phone: "+1 555 0100",
		});
		await send(`/api/mailboxes/${mailbox.id}/address-book/groups`, {
			name: "Launch team",
			members: [{ name: "Ada", address: "ada@example.test" }],
		});

		const created = await send(`/api/admin/mailboxes/${mailbox.id}/backups`, {});
		expect(created.status, await created.clone().text()).toBe(202);
		const queued = (await created.json<{ backup: MailboxBackup }>()).backup;
		expect(queued.status).toBe("queued");

		// The alarm normally does this; drive it directly so the test doesn't race it.
		await getRegistry(env).runBackupQueue();
		const list = await get<MailboxBackup[]>(`/api/admin/mailboxes/${mailbox.id}/backups`);
		const done = list.find((backup) => backup.id === queued.id)!;
		expect(done).toMatchObject({ status: "done", messageCount: 2, trigger: "manual" });
		expect(done.sizeBytes).toBeGreaterThan(0);

		// The download is a self-contained ZIP of manifest.json + messages.mbox.
		const download = await call(`/api/admin/mailboxes/${mailbox.id}/backups/${done.id}/download`);
		expect(download.status, await download.clone().text()).toBe(200);
		const bytes = new Uint8Array(await download.arrayBuffer());
		expect(new TextDecoder().decode(bytes.subarray(0, 2))).toBe("PK");

		// Destroy one conversation and change everything the manifest holds.
		const threads = (await get<ThreadPage>(`/api/mailboxes/${mailbox.id}/threads?label=ALL`)).threads;
		const doomed = threads.find((thread) => thread.subject === "Delete me")!;
		await send(`/api/mailboxes/${mailbox.id}/threads/modify`, { threadIds: [doomed.id], addLabelIds: ["TRASH"], removeLabelIds: ["INBOX"] });
		expect((await send(`/api/mailboxes/${mailbox.id}/threads/delete`, { threadIds: [doomed.id] })).status).toBe(200);
		await send(`/api/mailboxes/${mailbox.id}/settings`, { signature: "After the snapshot" }, "PATCH");
		await send(`/api/mailboxes/${mailbox.id}/blocked-senders`, { value: "other@example.test" });
		const filters = await get<{ id: string }[]>(`/api/mailboxes/${mailbox.id}/filters`);
		for (const filter of filters) await call(`/api/mailboxes/${mailbox.id}/filters/${filter.id}`, { method: "DELETE" });
		const groups = await get<ContactGroupSummary[]>(`/api/mailboxes/${mailbox.id}/address-book/groups`);
		for (const group of groups) await call(`/api/mailboxes/${mailbox.id}/address-book/groups/${group.id}`, { method: "DELETE" });

		const restore = await send(`/api/admin/mailboxes/${mailbox.id}/backups/${done.id}/restore`, { metadata: true });
		expect(restore.status, await restore.clone().text()).toBe(202);
		const job = await restore.json<ImportJob>();
		expect(job.restoreId).toBe(done.id);
		const finished = await runImport(mailbox, job.id);
		expect(finished).toMatchObject({ status: "done", imported: 1, skipped: 1, restoreId: done.id });

		const after = (await get<ThreadPage>(`/api/mailboxes/${mailbox.id}/threads?label=ALL`)).threads;
		expect(after.map((thread) => thread.subject).sort()).toEqual(["Delete me", "Keep me"]);

		// Metadata comes back: the old signature, label, filter, block and contact.
		expect((await get<MailboxSettings>(`/api/mailboxes/${mailbox.id}/settings`)).signature).toBe("Before the snapshot");
		const labels = await get<{ id: string; name: string; color: string | null }[]>(`/api/mailboxes/${mailbox.id}/labels`);
		expect(labels.find((item) => item.name === "Receipts")).toMatchObject({ color: "#3366ff" });
		const restoredFilters = await get<{ query: string; actions: { labelId: string | null }; enabled: boolean }[]>(`/api/mailboxes/${mailbox.id}/filters`);
		expect(restoredFilters).toHaveLength(1);
		expect(restoredFilters[0]!.query).toBe("from:shop@example.test");
		expect(restoredFilters[0]!.enabled).toBe(false);
		expect(labels.some((item) => item.name === "Receipts" && item.id === restoredFilters[0]!.actions.labelId)).toBe(true);
		const blocked = await get<{ value: string }[]>(`/api/mailboxes/${mailbox.id}/blocked-senders`);
		expect(blocked.map((sender) => sender.value)).toContain("spam@example.test");
		const contacts = await get<SavedContact[]>(`/api/mailboxes/${mailbox.id}/address-book`);
		expect(contacts.find((contact) => contact.name === "Ada")?.emails).toEqual(["ada@example.test"]);
		const restoredGroups = await get<ContactGroupSummary[]>(`/api/mailboxes/${mailbox.id}/address-book/groups`);
		expect(restoredGroups).toEqual([expect.objectContaining({ name: "Launch team", memberCount: 1 })]);

		const entries = await get<{ action: string; target: string }[]>("/api/admin/audit?limit=200");
		expect(entries.some((entry) => entry.action === "backup.created" && entry.target === done.id)).toBe(true);
		expect(entries.some((entry) => entry.action === "backup.downloaded" && entry.target === done.id)).toBe(true);
		expect(entries.some((entry) => entry.action === "mailbox.restored" && entry.target === mailbox.id)).toBe(true);
	});

	it("saves the schedule and only queues automatic snapshots in the chosen hour", async () => {
		expect(await get<MailboxBackupSettings>("/api/admin/backups/settings")).toEqual({ enabled: true, hourUtc: 3, keep: 14 });

		const saved = await send("/api/admin/backups/settings", { enabled: false, hourUtc: 10, keep: 5 }, "PUT");
		expect(saved.status, await saved.clone().text()).toBe(200);
		expect(await saved.json<MailboxBackupSettings>()).toEqual({ enabled: false, hourUtc: 10, keep: 5 });

		const registry = getRegistry(env);
		expect(await registry.enqueueScheduledBackups()).toBe(0);
		const otherHour = (new Date().getUTCHours() + 2) % 24;
		await send("/api/admin/backups/settings", { enabled: true, hourUtc: otherHour }, "PUT");
		expect(await registry.enqueueScheduledBackups()).toBe(0);

		// Match the current UTC hour and give the scheduler a mailbox with no snapshot yet.
		const mailbox = await makeMailbox();
		await send("/api/admin/backups/settings", { hourUtc: new Date().getUTCHours() }, "PUT");
		expect(await registry.enqueueScheduledBackups()).toBeGreaterThanOrEqual(1);
		const list = await get<MailboxBackup[]>(`/api/admin/mailboxes/${mailbox.id}/backups`);
		expect(list.some((backup) => backup.trigger === "scheduled")).toBe(true);

		const entries = await get<{ action: string; target: string }[]>("/api/admin/audit?limit=20");
		expect(entries.some((entry) => entry.action === "backup.settings" && entry.target === "backups")).toBe(true);
	});
});
