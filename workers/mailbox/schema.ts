import { htmlToText } from "../email/parse";
import type { Migration } from "../lib/migrate";
import { TEXT_LIMIT } from "./keys";

/**
 * MailboxDO queries its SQLite database directly (see MailboxDO.ts); this file
 * holds the schema as migrations.
 *
 * Gmail-style data model: everything is a label (INBOX, SENT, STARRED,
 * UNREAD, …). "Archive" means removing INBOX. A thread carries the union of
 * its messages' labels, kept denormalised in `thread_labels` so listing a
 * label is a single index scan.
 */

export const SystemLabel = {
	INBOX: "INBOX",
	SENT: "SENT",
	DRAFT: "DRAFT",
	SPAM: "SPAM",
	TRASH: "TRASH",
	STARRED: "STARRED",
	IMPORTANT: "IMPORTANT",
	UNREAD: "UNREAD",
	/** Sent but still inside the undo-send window (or waiting to retry). */
	OUTBOX: "OUTBOX",
	/** Out of the inbox until its snooze time. */
	SNOOZED: "SNOOZED",
	/** New mail in the conversation skips the Inbox and notifications. */
	MUTED: "MUTED",
	/** Mail from a first-time sender, waiting for Allow or Block. */
	SCREENER: "SCREENER",
} as const;
export type SystemLabelId = (typeof SystemLabel)[keyof typeof SystemLabel];

// Frozen: the labels that existed when migration 1 was written. Later ones are added by their own migration.
const systemLabelRows = ["INBOX", "SENT", "DRAFT", "SPAM", "TRASH", "STARRED", "IMPORTANT", "UNREAD"]
	.map((id) => `('${id}', '${id}', 'system', NULL, 0)`)
	.join(",\n\t\t\t\t");

/** "name address name address …" from a JSON array of EmailAddress, for the search index. */
const addressText = (column: string) =>
	`(SELECT coalesce(group_concat(coalesce(json_extract(value, '$.name'), '') || ' ' || json_extract(value, '$.address'), ' '), '')
	  FROM json_each(${column}))`;

const ftsRow = (m: string) => `${m}.subject,
	coalesce(${m}.from_name, '') || ' ' || ${m}.from_address,
	${addressText(`${m}."to"`)} || ' ' || ${addressText(`${m}.cc`)} || ' ' || ${addressText(`${m}.bcc`)},
	coalesce(${m}.text_body, '')`;

const ftsFilenames = (messageId: string) =>
	`UPDATE messages_fts SET filenames = (SELECT coalesce(group_concat(filename, ' '), '') FROM attachments WHERE message_id = ${messageId})
	 WHERE rowid = (SELECT rowid FROM messages WHERE id = ${messageId});`;

/**
 * Rewrites one message's filename entry in the search index. Call it once after a
 * message's attachment rows change; a per-row trigger would re-aggregate every
 * filename of the message once per attachment, which is quadratic in part count.
 */
export function reindexFilenames(sql: SqlStorage, messageId: string): void {
	sql.exec(
		`UPDATE messages_fts SET filenames = (SELECT coalesce(group_concat(filename, ' '), '') FROM attachments WHERE message_id = ?1)
		 WHERE rowid = (SELECT rowid FROM messages WHERE id = ?1)`,
		messageId,
	);
}

export const MAILBOX_MIGRATIONS: readonly Migration[] = [
	{
		version: 1,
		name: "init",
		sql: `
			CREATE TABLE labels (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL,
				type TEXT NOT NULL CHECK (type IN ('system', 'user')),
				color TEXT,
				created_at INTEGER NOT NULL
			);
			CREATE UNIQUE INDEX idx_labels_name ON labels(name COLLATE NOCASE);
			INSERT INTO labels (id, name, type, color, created_at) VALUES
				${systemLabelRows};

			CREATE TABLE threads (
				id TEXT PRIMARY KEY,
				subject TEXT NOT NULL,
				snippet TEXT NOT NULL,
				participants TEXT NOT NULL,
				message_count INTEGER NOT NULL,
				has_attachments INTEGER NOT NULL,
				last_message_at INTEGER NOT NULL
			);
			CREATE INDEX idx_threads_last ON threads(last_message_at);

			CREATE TABLE thread_labels (
				thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
				label_id TEXT NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
				last_message_at INTEGER NOT NULL,
				PRIMARY KEY (thread_id, label_id)
			);
			CREATE INDEX idx_thread_labels_list ON thread_labels(label_id, last_message_at);

			CREATE TABLE messages (
				id TEXT PRIMARY KEY,
				thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
				message_id TEXT,
				in_reply_to TEXT,
				"references" TEXT,
				from_address TEXT NOT NULL,
				from_name TEXT,
				"to" TEXT NOT NULL,
				cc TEXT NOT NULL,
				bcc TEXT NOT NULL,
				reply_to TEXT NOT NULL,
				subject TEXT NOT NULL,
				snippet TEXT NOT NULL,
				text_body TEXT,
				html_body TEXT,
				html_key TEXT,
				raw_key TEXT,
				size INTEGER NOT NULL,
				has_attachments INTEGER NOT NULL,
				auth_results TEXT,
				sent_at INTEGER NOT NULL,
				received_at INTEGER NOT NULL
			);
			CREATE INDEX idx_messages_thread ON messages(thread_id, sent_at);
			CREATE INDEX idx_messages_message_id ON messages(message_id);

			CREATE TABLE message_labels (
				message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
				label_id TEXT NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
				PRIMARY KEY (message_id, label_id)
			);
			CREATE INDEX idx_message_labels_label ON message_labels(label_id);

			CREATE TABLE attachments (
				id TEXT PRIMARY KEY,
				message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
				filename TEXT NOT NULL,
				mime_type TEXT NOT NULL,
				size INTEGER NOT NULL,
				content_id TEXT,
				disposition TEXT NOT NULL CHECK (disposition IN ('attachment', 'inline')),
				r2_key TEXT NOT NULL
			);
			CREATE INDEX idx_attachments_message ON attachments(message_id);
		`,
	},
	{
		version: 2,
		name: "threading",
		sql: `
			-- Subject with Re:/Fwd: stripped, for threading replies that lack References.
			ALTER TABLE threads ADD COLUMN normalized_subject TEXT NOT NULL DEFAULT '';
			CREATE INDEX idx_threads_subject ON threads(normalized_subject, last_message_at);
			-- Finds replies that arrived before the message they answer.
			CREATE INDEX idx_messages_in_reply_to ON messages(in_reply_to);
		`,
	},
	{
		version: 3,
		name: "sending",
		sql: `
			INSERT OR IGNORE INTO labels (id, name, type, color, created_at) VALUES ('OUTBOX', 'OUTBOX', 'system', NULL, 0);
			-- Drafts are messages with the DRAFT label. Once sent they wait in OUTBOX until send_at.
			ALTER TABLE messages ADD COLUMN send_at INTEGER;
			ALTER TABLE messages ADD COLUMN send_error TEXT;
			ALTER TABLE messages ADD COLUMN send_attempts INTEGER NOT NULL DEFAULT 0;
			CREATE INDEX idx_messages_send_at ON messages(send_at) WHERE send_at IS NOT NULL;
			CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
		`,
	},
	{
		version: 4,
		name: "search",
		/*
		 * Full-text index over every message, keyed by the messages table's rowid
		 * and kept in step by triggers. It stores its own copy of the text so
		 * snippets and ranking don't need joins.
		 */
		sql: `
			CREATE VIRTUAL TABLE messages_fts USING fts5(
				subject, sender, recipients, body, filenames,
				tokenize = 'unicode61 remove_diacritics 2'
			);

			CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages BEGIN
				INSERT INTO messages_fts (rowid, subject, sender, recipients, body, filenames)
				VALUES (new.rowid, ${ftsRow("new")}, '');
			END;
			CREATE TRIGGER messages_fts_update AFTER UPDATE OF subject, from_name, from_address, "to", cc, bcc, text_body ON messages BEGIN
				DELETE FROM messages_fts WHERE rowid = old.rowid;
				INSERT INTO messages_fts (rowid, subject, sender, recipients, body, filenames)
				VALUES (new.rowid, ${ftsRow("new")},
					(SELECT coalesce(group_concat(filename, ' '), '') FROM attachments WHERE message_id = new.id));
			END;
			CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages BEGIN
				DELETE FROM messages_fts WHERE rowid = old.rowid;
			END;
			CREATE TRIGGER attachments_fts_insert AFTER INSERT ON attachments BEGIN
				${ftsFilenames("new.message_id")}
			END;
			CREATE TRIGGER attachments_fts_delete AFTER DELETE ON attachments BEGIN
				${ftsFilenames("old.message_id")}
			END;

			INSERT INTO messages_fts (rowid, subject, sender, recipients, body, filenames)
			SELECT m.rowid, ${ftsRow("m")},
				(SELECT coalesce(group_concat(filename, ' '), '') FROM attachments WHERE message_id = m.id)
			FROM messages m;
		`,
		// HTML-only mail had no plain text; derive it so its body is searchable (the update trigger reindexes it).
		run: (sql) => {
			const rows = sql
				.exec<{ id: string; html_body: string }>("SELECT id, html_body FROM messages WHERE text_body IS NULL AND html_body IS NOT NULL")
				.toArray();
			for (const r of rows) sql.exec("UPDATE messages SET text_body = ? WHERE id = ?", htmlToText(r.html_body).slice(0, TEXT_LIMIT), r.id);
		},
	},
	{
		version: 5,
		name: "organising",
		sql: `
			INSERT OR IGNORE INTO labels (id, name, type, color, created_at) VALUES ('SNOOZED', 'SNOOZED', 'system', NULL, 0);

			-- When a label was put on a message; used to empty Trash and Spam after 30 days.
			ALTER TABLE message_labels ADD COLUMN added_at INTEGER;
			CREATE INDEX idx_message_labels_added ON message_labels(label_id, added_at);

			CREATE TABLE snoozes (
				thread_id TEXT PRIMARY KEY,
				until INTEGER NOT NULL,
				created_at INTEGER NOT NULL
			);
			CREATE INDEX idx_snoozes_until ON snoozes(until);

			-- People this mailbox has corresponded with, for recipient autocomplete.
			CREATE TABLE contacts (
				address TEXT PRIMARY KEY,
				name TEXT NOT NULL DEFAULT '',
				sent_count INTEGER NOT NULL DEFAULT 0,
				received_count INTEGER NOT NULL DEFAULT 0,
				last_contacted INTEGER NOT NULL
			);

			CREATE TABLE filters (
				id TEXT PRIMARY KEY,
				query TEXT NOT NULL,
				actions TEXT NOT NULL,
				created_at INTEGER NOT NULL
			);

			-- Who got a vacation reply, and when (one per sender every few days).
			CREATE TABLE vacation_replies (
				address TEXT PRIMARY KEY,
				sent_at INTEGER NOT NULL
			);

			INSERT INTO contacts (address, name, received_count, last_contacted)
			SELECT m.from_address, MAX(coalesce(m.from_name, '')), COUNT(*), MAX(m.received_at)
			FROM messages m
			WHERE m.from_address != ''
			  AND NOT EXISTS (SELECT 1 FROM message_labels ml WHERE ml.message_id = m.id AND ml.label_id IN ('SENT', 'DRAFT', 'OUTBOX'))
			GROUP BY m.from_address;

			INSERT INTO contacts (address, name, sent_count, last_contacted)
			SELECT json_extract(r.value, '$.address'), MAX(coalesce(json_extract(r.value, '$.name'), '')), COUNT(*), MAX(m.received_at)
			FROM messages m
			JOIN message_labels ml ON ml.message_id = m.id AND ml.label_id = 'SENT',
			     json_each(json_array(json(m."to"), json(m.cc), json(m.bcc))) AS lists,
			     json_each(lists.value) AS r
			WHERE true
			GROUP BY json_extract(r.value, '$.address')
			ON CONFLICT (address) DO UPDATE SET
				sent_count = excluded.sent_count,
				last_contacted = MAX(contacts.last_contacted, excluded.last_contacted),
				name = CASE WHEN contacts.name = '' THEN excluded.name ELSE contacts.name END;
		`,
		// Existing Trash and Spam start their 30 days now.
		run: (sql) => {
			sql.exec("UPDATE message_labels SET added_at = ? WHERE label_id IN ('TRASH', 'SPAM')", Date.now());
		},
	},
	{
		version: 6,
		name: "reference index",
		sql: `
			-- Every Message-ID a message points at (In-Reply-To and References), so a parent that
			-- arrives after its replies can find them, however the replies named it.
			CREATE TABLE message_refs (
				ref TEXT NOT NULL,
				message_id TEXT NOT NULL,
				PRIMARY KEY (ref, message_id)
			) WITHOUT ROWID;
			CREATE INDEX idx_message_refs_message ON message_refs(message_id);
			CREATE TRIGGER message_refs_cleanup AFTER DELETE ON messages BEGIN
				DELETE FROM message_refs WHERE message_id = old.id;
			END;

			INSERT OR IGNORE INTO message_refs (ref, message_id)
			SELECT in_reply_to, id FROM messages WHERE in_reply_to IS NOT NULL AND in_reply_to != '';
			INSERT OR IGNORE INTO message_refs (ref, message_id)
			SELECT j.value, m.id FROM messages m, json_each(m."references") j
			WHERE json_valid(m."references") AND j.type = 'text' AND j.value != '';
		`,
	},
	{
		version: 7,
		name: "address book",
		sql: `
			-- Contacts saved by hand or imported (the contacts table remembers everyone you correspond with).
			CREATE TABLE address_book (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL DEFAULT '',
				phone TEXT NOT NULL DEFAULT '',
				company TEXT NOT NULL DEFAULT '',
				notes TEXT NOT NULL DEFAULT '',
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL
			);
			-- Each address belongs to at most one saved contact.
			CREATE TABLE address_book_emails (
				address TEXT PRIMARY KEY,
				contact_id TEXT NOT NULL,
				position INTEGER NOT NULL
			) WITHOUT ROWID;
			CREATE INDEX idx_address_book_emails_contact ON address_book_emails(contact_id, position);
		`,
	},
	{
		version: 8,
		name: "mute",
		sql: `
			INSERT OR IGNORE INTO labels (id, name, type, color, created_at) VALUES ('MUTED', 'MUTED', 'system', NULL, 0);
		`,
	},
	{
		version: 9,
		name: "spam signals",
		sql: `
			-- Why a message may be spam (blocked sender, failed authentication), as JSON.
			ALTER TABLE messages ADD COLUMN spam_signals TEXT;

			-- Addresses (value = user@domain) and whole domains (value = domain).
			CREATE TABLE blocked_senders (
				id TEXT PRIMARY KEY,
				kind TEXT NOT NULL CHECK (kind IN ('address', 'domain')),
				value TEXT NOT NULL UNIQUE,
				created_at INTEGER NOT NULL
			);
		`,
	},
	{
		version: 10,
		name: "open tracking",
		sql: `
			-- The composer's saved preference for this draft.
			ALTER TABLE messages ADD COLUMN track_opens INTEGER NOT NULL DEFAULT 0;
			-- Set only when a tracked send is queued; cleared on cancel or failure.
			ALTER TABLE messages ADD COLUMN tracking_origin TEXT;

			-- One row per message: when it was first/last fetched, and how many times.
			CREATE TABLE message_opens (
				message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
				first_opened_at INTEGER NOT NULL,
				last_opened_at INTEGER NOT NULL,
				open_count INTEGER NOT NULL
			);

			-- Foreign keys may not be enforced, so delete child rows explicitly.
			CREATE TRIGGER message_opens_cleanup AFTER DELETE ON messages BEGIN
				DELETE FROM message_opens WHERE message_id = old.id;
			END;
		`,
	},
	{
		version: 11,
		name: "attachment index once per message",
		/*
		 * The per-row triggers re-aggregated every filename of the message and rewrote
		 * its whole search row once per attachment, so filing an n-part message cost
		 * O(n^2) inside the Durable Object's single synchronous transaction. Every
		 * attachment write site now calls reindexFilenames() once instead.
		 */
		sql: `
			DROP TRIGGER IF EXISTS attachments_fts_insert;
			DROP TRIGGER IF EXISTS attachments_fts_delete;
		`,
	},
	{
		version: 12,
		name: "outbox sender",
		sql: `
			-- Who queued a scheduled send, so delivery can re-check that they still have access.
			ALTER TABLE messages ADD COLUMN queued_by TEXT;
		`,
	},
	{
		version: 13,
		name: "agent send approvals",
		sql: `
			-- Sends an API token asked for, waiting for a person to approve or reject them.
			-- The draft itself is the snapshot: editing a pending approval edits the draft.
			CREATE TABLE approvals (
				id TEXT PRIMARY KEY,
				draft_id TEXT NOT NULL,
				status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'sent', 'failed')),
				requested_by TEXT NOT NULL,
				requested_by_token TEXT,
				created_at INTEGER NOT NULL,
				decided_by TEXT,
				decided_at INTEGER,
				error TEXT
			);
			CREATE INDEX idx_approvals_status ON approvals(status, created_at);
			CREATE INDEX idx_approvals_draft ON approvals(draft_id);
		`,
	},
	{
		version: 14,
		name: "delivery ledger",
		sql: `
			-- What happened to every outbound message: queued, sent, delivered, bounced,
			-- opened, clicked… Both the Sent view and the webhook stream read this table.
			CREATE TABLE delivery_events (
				id TEXT PRIMARY KEY,
				-- messages.id, not the RFC 5322 Message-ID.
				email_id TEXT NOT NULL,
				type TEXT NOT NULL,
				source TEXT NOT NULL,
				recipient TEXT,
				url TEXT,
				error_cause TEXT,
				error_detail TEXT,
				metadata TEXT,
				occurred_at INTEGER NOT NULL,
				-- Provider events may be redelivered; a present key makes the insert idempotent.
				dedupe_key TEXT
			);
			CREATE INDEX idx_events_email ON delivery_events(email_id, occurred_at);
			CREATE UNIQUE INDEX idx_events_dedupe ON delivery_events(dedupe_key) WHERE dedupe_key IS NOT NULL;

			-- The collapsed lifecycle truth, cached so the Sent list needs no aggregate join.
			ALTER TABLE messages ADD COLUMN delivery_status TEXT;

			-- Foreign keys may not be enforced, so delete child rows explicitly.
			CREATE TRIGGER delivery_events_cleanup AFTER DELETE ON messages BEGIN
				DELETE FROM delivery_events WHERE email_id = old.id;
			END;
		`,
	},
	{
		version: 15,
		name: "webhook outbox",
		sql: `
			-- Events this mailbox produced, newest last, for webhook fan-out and the
			-- /api/events stream. Kept for 24 hours; the webhook cursor is the
			-- highest id already handed to the directory. event_id is stable, so a
			-- redelivered ledger row can't produce a second event.
			CREATE TABLE outbox_events (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				event_id TEXT NOT NULL UNIQUE,
				type TEXT NOT NULL,
				payload TEXT NOT NULL,
				created_at INTEGER NOT NULL
			);
			CREATE INDEX idx_outbox_events_id ON outbox_events(id);
		`,
	},
	{
		version: 16,
		name: "delivered-to",
		sql: `
			-- The envelope recipient this message was delivered to, without a plus tag.
			-- A reply defaults its From to this address when it is one of the mailbox's aliases.
			ALTER TABLE messages ADD COLUMN delivered_to TEXT;
		`,
	},
	{
		version: 17,
		name: "screener",
		sql: `
			-- First-contact mail waits here until the mailbox's people allow or block the sender.
			INSERT OR IGNORE INTO labels (id, name, type, color, created_at) VALUES ('SCREENER', 'Screener', 'system', NULL, 0);

			-- A sender's verdict from the Screener. "blocked" is also added to blocked_senders,
			-- so future mail is filed as Spam by the ordinary blocked-sender path.
			CREATE TABLE screener_senders (
				address TEXT PRIMARY KEY,
				state TEXT NOT NULL CHECK (state IN ('allowed', 'blocked')),
				created_at INTEGER NOT NULL
			);
		`,
	},
	{
		version: 18,
		name: "imports",
		sql: `
			-- Files copied from another mail server (an mbox, one .eml or a zip of them).
			-- The alarm reads them in small batches; cursor is a byte offset (mbox/eml)
			-- or an entry index (zip), so an interrupted run resumes where it stopped.
			CREATE TABLE imports (
				id TEXT PRIMARY KEY,
				kind TEXT NOT NULL CHECK (kind IN ('mbox', 'eml', 'zip')),
				filename TEXT NOT NULL,
				r2_key TEXT NOT NULL,
				size INTEGER NOT NULL,
				status TEXT NOT NULL CHECK (status IN ('uploading', 'queued', 'running', 'paused', 'done', 'failed', 'cancelled')),
				cursor TEXT,
				imported INTEGER NOT NULL DEFAULT 0,
				skipped INTEGER NOT NULL DEFAULT 0,
				failed INTEGER NOT NULL DEFAULT 0,
				error TEXT,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL
			);
			CREATE INDEX idx_imports_created ON imports(created_at DESC);
		`,
	},
	{
		version: 19,
		name: "analytics indexes",
		/*
		 * Analytics scans one local-day window of sent or received mail. Without
		 * these, every range read would be a full table scan; the sender and
		 * ledger-type indexes back the grouped top lists. No data changes.
		 */
		sql: `
			CREATE INDEX idx_messages_sent_at ON messages(sent_at);
			CREATE INDEX idx_messages_received_at ON messages(received_at);
			CREATE INDEX idx_messages_from ON messages(from_address);
			CREATE INDEX idx_delivery_events_type ON delivery_events(type, occurred_at);
		`,
	},
	{
		version: 20,
		name: "idempotency keys",
		sql: `
			-- A caller's Idempotency-Key and the answer it already got, so a
			-- retried send returns the same result instead of sending twice.
			-- response is NULL while the original request is still running.
			CREATE TABLE idempotency_keys (
				key TEXT PRIMARY KEY,
				operation TEXT NOT NULL,
				status INTEGER NOT NULL DEFAULT 0,
				response TEXT,
				created_at INTEGER NOT NULL
			);
			CREATE INDEX idx_idempotency_created ON idempotency_keys(created_at);
		`,
	},
	{
		version: 21,
		name: "draft versions",
		sql: `
			-- Bumped on every draft edit so two tabs can't silently overwrite each
			-- other. Messages that aren't drafts keep their default.
			ALTER TABLE messages ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
		`,
	},
	{
		version: 22,
		name: "mailbox restores",
		sql: `
			-- A restore is an import whose file is the snapshot's mbox. The manifest
			-- restores settings, labels, filters, blocked senders and contacts once
			-- its messages are in; restore_id is the snapshot the directory listed.
			ALTER TABLE imports ADD COLUMN restore_id TEXT;
			ALTER TABLE imports ADD COLUMN restore_manifest_key TEXT;
			ALTER TABLE imports ADD COLUMN restore_metadata INTEGER NOT NULL DEFAULT 0;
		`,
	},
	{
		version: 23,
		name: "team triage",
		sql: `
			-- One person at a time owns a conversation. The address is a mailbox
			-- member; removing that member clears their assignments.
			ALTER TABLE threads ADD COLUMN assigned_to TEXT;
			ALTER TABLE threads ADD COLUMN assigned_at INTEGER;
			ALTER TABLE threads ADD COLUMN assigned_by TEXT;
			CREATE INDEX idx_threads_assigned ON threads(assigned_to, last_message_at) WHERE assigned_to IS NOT NULL;

			-- Internal notes belong to the conversation, follow its lifecycle, and are
			-- never part of an mbox export. The body is plain text.
			CREATE TABLE thread_notes (
				id TEXT PRIMARY KEY,
				thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
				author TEXT NOT NULL,
				body TEXT NOT NULL,
				created_at INTEGER NOT NULL
			);
			CREATE INDEX idx_thread_notes_thread ON thread_notes(thread_id, created_at);
		`,
	},
	{
		version: 24,
		name: "note mentions",
		sql: `
			-- Addresses named with @ in a note. Stored separately from the body so
			-- renaming nobody and editing text can't change who was notified.
			ALTER TABLE thread_notes ADD COLUMN mentions TEXT NOT NULL DEFAULT '[]';
		`,
	},
	{
		version: 25,
		name: "contact groups",
		sql: `
			-- Mailing lists for the composer. Members can be saved contacts or
			-- simply addresses; deleting a group leaves both alone.
			CREATE TABLE contact_groups (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL COLLATE NOCASE UNIQUE,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL
			);
			CREATE TABLE contact_group_members (
				group_id TEXT NOT NULL REFERENCES contact_groups(id) ON DELETE CASCADE,
				address TEXT NOT NULL,
				name TEXT NOT NULL DEFAULT '',
				position INTEGER NOT NULL,
				PRIMARY KEY (group_id, address)
			) WITHOUT ROWID;
			CREATE INDEX idx_contact_group_members_address ON contact_group_members(address);
		`,
	},
	{
		version: 26,
		name: "mail merge",
		sql: `
			-- One personalized send per recipient, paced by the mailbox alarm. The
			-- template is kept once; each recipient remembers whether its message
			-- has been created yet.
			CREATE TABLE mail_merges (
				id TEXT PRIMARY KEY,
				subject TEXT NOT NULL,
				html TEXT NOT NULL,
				from_address TEXT NOT NULL,
				from_name TEXT NOT NULL DEFAULT '',
				created_by TEXT,
				created_at INTEGER NOT NULL,
				cancelled_at INTEGER
			);
			CREATE TABLE mail_merge_recipients (
				merge_id TEXT NOT NULL REFERENCES mail_merges(id) ON DELETE CASCADE,
				address TEXT NOT NULL,
				name TEXT NOT NULL DEFAULT '',
				company TEXT NOT NULL DEFAULT '',
				position INTEGER NOT NULL,
				message_id TEXT,
				PRIMARY KEY (merge_id, address)
			) WITHOUT ROWID;
			CREATE INDEX idx_mail_merge_recipients_message ON mail_merge_recipients(message_id);
		`,
	},
	{
		version: 27,
		name: "filter management",
		sql: `
			-- A paused rule stays visible and keeps its place; position replaces
			-- created_at as the run order, so rules can be moved up and down.
			ALTER TABLE filters ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
			ALTER TABLE filters ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
			UPDATE filters SET position = (
				SELECT COUNT(*) FROM filters f2
				WHERE f2.created_at < filters.created_at
				   OR (f2.created_at = filters.created_at AND f2.rowid < filters.rowid)
			);
		`,
	},
	{
		version: 28,
		name: "approval content binding",
		sql: `
			-- The identity of the message a person actually reviewed. A draft that
			-- changed after the preview can no longer be approved.
			ALTER TABLE approvals ADD COLUMN content_binding TEXT;
		`,
	},
	{
		version: 29,
		name: "filter author",
		sql: `
			-- Who saved a rule, so a member's forwarding or routing stops when they
			-- lose access instead of outliving their membership.
			ALTER TABLE filters ADD COLUMN created_by TEXT;
		`,
	},
	{
		version: 30,
		name: "content hashes",
		sql: `
			-- A Message-ID can repeat for different messages. The content hash lets
			-- dedupe skip a redelivery without dropping a distinct message.
			ALTER TABLE messages ADD COLUMN content_hash TEXT;
			CREATE INDEX idx_messages_message_hash ON messages(message_id, content_hash);
			-- Delivery events are kept for analytics, then pruned by age.
			CREATE INDEX idx_events_occurred ON delivery_events(occurred_at);
		`,
	},
	{
		version: 31,
		name: "per-user writing identity",
		sql: `
			-- A shared mailbox can have one signature, default From and alias
			-- identity per person. A missing row falls back to the mailbox settings,
			-- so existing mailboxes keep their current behaviour.
			CREATE TABLE user_identity (
				user_email TEXT PRIMARY KEY,
				signature TEXT NOT NULL DEFAULT '',
				default_from TEXT,
				alias_identities TEXT NOT NULL DEFAULT '{}',
				updated_at INTEGER NOT NULL
			);
		`,
	},
	{
		version: 32,
		name: "pause authorless forwarding",
		sql: `
			-- A rule with no author cannot be re-checked against a live role. Stop
			-- legacy and imported forwarding rules until a current member saves them.
			UPDATE filters
			   SET enabled = 0,
			       actions = json_set(actions, '$.forwardTo', NULL)
			 WHERE created_by IS NULL
			   AND json_extract(actions, '$.forwardTo') IS NOT NULL;
		`,
	},
	{
		version: 33,
		name: "screened message origin",
		sql: `
			-- Remembers that a message was held by the Screener even after it is
			-- allowed or blocked, so a thread with visible mail stays visible.
			ALTER TABLE messages ADD COLUMN screened_at INTEGER;
			CREATE INDEX idx_messages_thread_screened ON messages(thread_id, screened_at);
		`,
	},
];
