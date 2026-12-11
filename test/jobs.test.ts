import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { AdminJobs } from "../shared/api";
import type { WebhookEvent } from "../shared/webhooks";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { getRegistry } from "../workers/registry/RegistryDO";
import { makeMailbox } from "./helpers";

const TEST_ADMIN = "admin@example.test";
const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));

describe("GET /api/admin/jobs", () => {
	it("reports bounded queue counts and the newest failed rows", async () => {
		const mb = await makeMailbox();
		const registry = getRegistry(env);
		await registry.pauseWebhookDeliveries(true);
		const now = Date.now();

		const backup = await registry.enqueueMailboxBackup({ mailboxId: mb.id, trigger: "manual", createdBy: TEST_ADMIN });
		await runInDurableObject(registry, (_instance, state) => {
			state.storage.sql.exec("UPDATE mailbox_backups SET status = 'failed', error = ? WHERE id = ?", "Disk full", backup.id);
		});

		await runInDurableObject(getMailbox(env, mb.id), (_instance, state) => {
			const sql = state.storage.sql;
			sql.exec(
				`INSERT INTO imports (id, kind, filename, r2_key, size, status, cursor, imported, skipped, failed, error, created_at, updated_at)
				 VALUES ('import-failed', 'eml', 'old.eml', 'k1', 10, 'failed', NULL, 1, 0, 1, 'Bad message', ?, ?)`,
				now,
				now,
			);
			sql.exec(
				`INSERT INTO imports (id, kind, filename, r2_key, size, status, cursor, imported, skipped, failed, error, created_at, updated_at)
				 VALUES ('import-running', 'mbox', 'archive.mbox', 'k2', 10, 'running', '0', 1, 0, 0, NULL, ?, ?)`,
				now,
				now,
			);
			sql.exec(
				`INSERT INTO threads (id, subject, snippet, participants, message_count, has_attachments, last_message_at, normalized_subject)
				 VALUES ('thread-jobs', 'Queue check', '', '[]', 2, 0, ?, 'queue check')`,
				now,
			);
			sql.exec(
				`INSERT INTO messages (id, thread_id, from_address, from_name, "to", cc, bcc, reply_to, subject, snippet, text_body, size, has_attachments, sent_at, received_at, send_at, send_error)
				 VALUES ('message-queued', 'thread-jobs', ?, 'Me', '[]', '[]', '[]', '[]', 'Queued', '', '', 1, 0, ?, ?, ?, NULL)`,
				mb.address,
				now,
				now,
				now + 60_000,
			);
			sql.exec(
				`INSERT INTO messages (id, thread_id, from_address, from_name, "to", cc, bcc, reply_to, subject, snippet, text_body, size, has_attachments, sent_at, received_at, send_at, send_error)
				 VALUES ('message-failed', 'thread-jobs', ?, 'Me', '[]', '[]', '[]', '[]', 'Failed', '', '', 1, 0, ?, ?, NULL, 'Rejected by the mail service')`,
				mb.address,
				now,
				now,
			);
			sql.exec("INSERT INTO message_labels (message_id, label_id) VALUES ('message-queued', 'OUTBOX')");
			sql.exec("INSERT INTO message_labels (message_id, label_id) VALUES ('message-failed', 'DRAFT')");
		});

		const endpoint = await registry.createWebhookEndpoint({
			name: "Ops hook",
			url: "https://hooks.example.test/ops",
			events: ["message.received"],
			mailboxIds: [mb.id],
			secret: "test-secret",
			createdBy: TEST_ADMIN,
		});
		const event = (id: string): WebhookEvent => ({
			id,
			type: "message.received",
			created_at: now,
			mailbox: mb.id,
			data: {
				id: "message-1",
				thread_id: "thread-jobs",
				from: "alice@sender.test",
				from_name: "Alice",
				to: [mb.address],
				cc: [],
				subject: "Queue check",
				snippet: "",
				has_attachments: false,
				labels: ["INBOX"],
				folder: "inbox",
				spam: false,
				detail: { reason: "Test" },
			},
		});
		expect(await registry.enqueueWebhookEvents(mb.id, [event("evt-ok"), event("evt-failed")])).toBe(2);
		await runInDurableObject(registry, (_instance, state) => {
			state.storage.sql.exec(
				"UPDATE webhook_deliveries SET status = 'failed', error = ? WHERE endpoint_id = ? AND event_id = 'evt-failed'",
				"Timed out",
				endpoint.id,
			);
		});

		const response = await call("/api/admin/jobs");
		expect(response.status).toBe(200);
		const jobs = await response.json<AdminJobs>();

		expect(jobs.backups.counts).toEqual({ queued: 0, running: 0, failed: 1 });
		expect(jobs.backups.failed[0]).toMatchObject({ id: backup.id, mailboxId: mb.id, error: "Disk full" });

		expect(jobs.imports.running).toBe(1);
		expect(jobs.imports.failed).toBe(1);
		expect(jobs.imports.truncated).toBe(false);
		const importView = jobs.imports.mailboxes.find((entry) => entry.mailboxId === mb.id)!;
		expect(importView.address).toBe(mb.address);
		expect(importView.rows.map((row) => row.status).sort()).toEqual(["failed", "running"]);

		expect(jobs.outbox.queued).toBe(1);
		expect(jobs.outbox.failed).toBe(1);
		const outboxView = jobs.outbox.mailboxes.find((entry) => entry.mailboxId === mb.id)!;
		expect(outboxView.rows[0]).toMatchObject({ id: "message-failed", error: "Rejected by the mail service", scheduledFor: null });

		expect(jobs.webhooks.counts).toEqual({ pending: 1, failed: 1 });
		expect(jobs.webhooks.failed[0]).toMatchObject({ endpointId: endpoint.id, endpointName: "Ops hook", error: "Timed out" });
		await registry.pauseWebhookDeliveries(false);
	});

	it("bounds the mailbox scan instead of walking every mailbox", async () => {
		await makeMailbox();
		await makeMailbox();
		const registry = getRegistry(env);
		const page = await registry.listMailboxAddresses(1);
		expect(page.mailboxes).toHaveLength(1);
		expect(page.truncated).toBe(true);
	});
});
