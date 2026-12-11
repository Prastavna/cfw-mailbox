import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { MAILBOX_MIGRATIONS } from "../workers/mailbox/schema";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { runMigrations, type Migration } from "../workers/lib/migrate";
import { getRegistry } from "../workers/registry/RegistryDO";
import { REGISTRY_MIGRATIONS } from "../workers/registry/schema";
import { makeMailbox } from "./helpers";

/**
 * Applies every migration from an empty database, as a fresh deployment would,
 * and checks the schema that results. The tracking test covers one upgrade path
 * from an old version; this one covers the whole history in order.
 */

function tableNames(sql: SqlStorage): string[] {
	return sql
		.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
		.toArray()
		.map((row) => row.name);
}

function objectNames(sql: SqlStorage, type: "index" | "trigger" | "view"): string[] {
	return sql
		.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = ? ORDER BY name", type)
		.toArray()
		.map((row) => row.name);
}

function columns(sql: SqlStorage, table: string): string[] {
	return sql
		.exec<{ name: string }>(`PRAGMA table_info("${table}")`)
		.toArray()
		.map((row) => row.name);
}

/** Drops everything the worker created, leaving an empty database. */
function resetStorage(sql: SqlStorage): void {
	for (const name of objectNames(sql, "trigger")) sql.exec(`DROP TRIGGER IF EXISTS "${name}"`);
	for (const name of objectNames(sql, "view")) sql.exec(`DROP VIEW IF EXISTS "${name}"`);
	// Dropping the virtual table removes its FTS5 shadow tables too.
	sql.exec("DROP TABLE IF EXISTS messages_fts");
	for (const name of tableNames(sql)) {
		if (name.startsWith("messages_fts_")) continue;
		sql.exec(`DROP TABLE IF EXISTS "${name}"`);
	}
}

function applied(sql: SqlStorage): { version: number; name: string }[] {
	return sql.exec<{ version: number; name: string }>("SELECT version, name FROM _migrations ORDER BY version").toArray();
}

function expectVersions(sql: SqlStorage, migrations: readonly Migration[]): void {
	expect(applied(sql)).toEqual(migrations.map(({ version, name }) => ({ version, name })));
	// Strictly increasing from 1, so a reordered or duplicate migration shows up here.
	const versions = migrations.map((migration) => migration.version);
	expect(versions[0]).toBe(1);
	for (let i = 1; i < versions.length; i++) expect(versions[i], `version after ${versions[i - 1]}`).toBeGreaterThan(versions[i - 1]!);
}

describe("registry migrations from empty", () => {
	it("creates every table and column, in order, and is idempotent", async () => {
		const registry = getRegistry(env);
		const result = await runInDurableObject(registry, (_instance, state) => {
			const sql = state.storage.sql;
			resetStorage(sql);
			expect(tableNames(sql)).toEqual([]);

			runMigrations(state.storage, REGISTRY_MIGRATIONS);
			expectVersions(sql, REGISTRY_MIGRATIONS);

			const tables = tableNames(sql);
			const expectedTables = [
				"aliases",
				"api_tokens",
				"audit_log",
				"deleted_mailboxes",
				"domains",
				"mailbox_backups",
				"mailbox_members",
				"mailboxes",
				"push_subscriptions",
				"server_keys",
				"update_cache",
				"user_extensions",
				"user_flags",
				"webhook_deliveries",
				"webhook_endpoints",
			];
			for (const table of expectedTables) expect(tables, table).toContain(table);

			expect(columns(sql, "domains")).toEqual(["domain", "created_at", "catch_all_mailbox_id"]);
			expect(columns(sql, "mailbox_members")).toEqual(["mailbox_id", "user_email", "role", "created_at"]);
			expect(columns(sql, "aliases")).toEqual(["address", "mailbox_id", "created_at", "display_name"]);
			expect(columns(sql, "api_tokens")).toEqual([
				"id",
				"name",
				"user_email",
				"scopes",
				"mailbox_ids",
				"secret_hash",
				"created_by",
				"created_at",
				"expires_at",
				"last_used_at",
				"last_used_ip",
				"revoked_at",
			]);
			expect(columns(sql, "webhook_endpoints")).toEqual([
				"id",
				"name",
				"url",
				"events",
				"mailbox_ids",
				"secret_sealed",
				"enabled",
				"created_at",
				"created_by",
				"consecutive_failures",
				"failing_since",
				"disabled_at",
			]);
			expect(columns(sql, "mailbox_backups")).toEqual([
				"id",
				"mailbox_id",
				"created_at",
				"started_at",
				"completed_at",
				"status",
				"trigger",
				"created_by",
				"message_count",
				"size_bytes",
				"error",
			]);

			const indexes = objectNames(sql, "index");
			for (const index of [
				"idx_mailboxes_domain",
				"idx_members_user",
				"idx_push_user",
				"idx_tokens_user",
				"idx_deliveries_endpoint",
				"idx_deliveries_due",
				"idx_deliveries_event",
				"idx_aliases_mailbox",
				"idx_deleted_mailboxes_due",
				"idx_audit_created",
				"idx_mailbox_backups_mailbox",
				"idx_mailbox_backups_status",
			]) {
				expect(indexes, index).toContain(index);
			}

			// Running the same list again changes nothing.
			runMigrations(state.storage, REGISTRY_MIGRATIONS);
			expectVersions(sql, REGISTRY_MIGRATIONS);
			return { tables, migrations: applied(sql).length };
		});

		expect(result.tables).toContain("audit_log");
		expect(result.migrations).toBe(REGISTRY_MIGRATIONS.length);
	});
});

describe("mailbox migrations from empty", () => {
	it("creates every table, column, index and trigger, in order", async () => {
		const mailbox = await makeMailbox();
		const result = await runInDurableObject(getMailbox(env, mailbox.id), (_instance, state) => {
			const sql = state.storage.sql;
			resetStorage(sql);
			expect(tableNames(sql)).toEqual([]);

			runMigrations(state.storage, MAILBOX_MIGRATIONS);
			expectVersions(sql, MAILBOX_MIGRATIONS);

			const tables = tableNames(sql);
			for (const table of [
				"labels",
				"threads",
				"thread_labels",
				"messages",
				"message_labels",
				"attachments",
				"settings",
				"snoozes",
				"contacts",
				"filters",
				"vacation_replies",
				"message_refs",
				"address_book",
				"address_book_emails",
				"blocked_senders",
				"message_opens",
				"approvals",
				"delivery_events",
				"outbox_events",
				"screener_senders",
				"imports",
				"idempotency_keys",
				"thread_notes",
				"contact_groups",
				"contact_group_members",
				"mail_merges",
				"mail_merge_recipients",
				"messages_fts",
			]) {
				expect(tables, table).toContain(table);
			}

			const messageColumns = columns(sql, "messages");
			for (const column of [
				"send_at",
				"send_error",
				"send_attempts",
				"spam_signals",
				"track_opens",
				"tracking_origin",
				"queued_by",
				"delivery_status",
				"delivered_to",
				"version",
			]) {
				expect(messageColumns, column).toContain(column);
			}
			for (const column of ["normalized_subject", "assigned_to", "assigned_at", "assigned_by"]) {
				expect(columns(sql, "threads"), column).toContain(column);
			}
			expect(columns(sql, "message_labels")).toContain("added_at");
			expect(columns(sql, "thread_notes")).toContain("mentions");
			expect(columns(sql, "approvals")).toContain("content_binding");
			expect(columns(sql, "imports")).toEqual([
				"id",
				"kind",
				"filename",
				"r2_key",
				"size",
				"status",
				"cursor",
				"imported",
				"skipped",
				"failed",
				"error",
				"created_at",
				"updated_at",
				"restore_id",
				"restore_manifest_key",
				"restore_metadata",
			]);
			expect(columns(sql, "filters")).toEqual(["id", "query", "actions", "created_at", "enabled", "position", "created_by"]);

			const indexes = objectNames(sql, "index");
			for (const index of [
				"idx_threads_last",
				"idx_thread_labels_list",
				"idx_messages_thread",
				"idx_messages_message_id",
				"idx_messages_in_reply_to",
				"idx_messages_send_at",
				"idx_message_labels_label",
				"idx_message_labels_added",
				"idx_threads_subject",
				"idx_snoozes_until",
				"idx_message_refs_message",
				"idx_address_book_emails_contact",
				"idx_approvals_status",
				"idx_approvals_draft",
				"idx_events_email",
				"idx_events_dedupe",
				"idx_outbox_events_id",
				"idx_imports_created",
				"idx_messages_sent_at",
				"idx_messages_received_at",
				"idx_messages_from",
				"idx_delivery_events_type",
				"idx_idempotency_created",
				"idx_threads_assigned",
				"idx_contact_group_members_address",
				"idx_mail_merge_recipients_message",
			]) {
				expect(indexes, index).toContain(index);
			}

			const triggers = objectNames(sql, "trigger");
			for (const trigger of ["messages_fts_insert", "messages_fts_update", "messages_fts_delete", "message_refs_cleanup", "message_opens_cleanup", "delivery_events_cleanup"]) {
				expect(triggers, trigger).toContain(trigger);
			}
			// Migration 11 removed the per-row attachment triggers.
			expect(triggers).not.toContain("attachments_fts_insert");
			expect(triggers).not.toContain("attachments_fts_delete");

			const labels = sql
				.exec<{ id: string }>("SELECT id FROM labels ORDER BY id")
				.toArray()
				.map((row) => row.id);
			expect(labels).toEqual([
				"DRAFT",
				"IMPORTANT",
				"INBOX",
				"MUTED",
				"OUTBOX",
				"SCREENER",
				"SENT",
				"SNOOZED",
				"SPAM",
				"STARRED",
				"TRASH",
				"UNREAD",
			]);

			// FTS indexes are usable, not just present.
			sql.exec(
				"INSERT INTO threads (id, subject, snippet, participants, message_count, has_attachments, last_message_at, normalized_subject) VALUES ('t1', 'Hello', '', '[]', 1, 0, 1, 'hello')",
			);
			sql.exec(
				"INSERT INTO messages (id, thread_id, from_address, from_name, \"to\", cc, bcc, reply_to, subject, snippet, text_body, size, has_attachments, sent_at, received_at) VALUES ('m1', 't1', 'a@x.test', '', '[]', '[]', '[]', '[]', 'Hello', '', 'hello world', 1, 0, 1, 1)",
			);
			expect(sql.exec("SELECT rowid FROM messages_fts WHERE messages_fts MATCH 'hello'").toArray()).toHaveLength(1);

			return { migrations: applied(sql).length };
		});

		expect(result.migrations).toBe(MAILBOX_MIGRATIONS.length);
	});
});
