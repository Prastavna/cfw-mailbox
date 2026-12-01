import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { Migration } from "../lib/migrate";

export const domains = sqliteTable("domains", {
	domain: text("domain").primaryKey(),
	createdAt: integer("created_at").notNull(),
});

export const mailboxes = sqliteTable("mailboxes", {
	// Stable ID, also used to address the mailbox's Durable Object, so the
	// address or display name can change without moving any data.
	id: text("id").primaryKey(),
	address: text("address").notNull().unique(),
	domain: text("domain")
		.notNull()
		.references(() => domains.domain),
	displayName: text("display_name").notNull(),
	createdAt: integer("created_at").notNull(),
});

export const mailboxMembers = sqliteTable(
	"mailbox_members",
	{
		mailboxId: text("mailbox_id")
			.notNull()
			.references(() => mailboxes.id, { onDelete: "cascade" }),
		userEmail: text("user_email").notNull(),
		role: text("role", { enum: ["owner", "member", "viewer"] }).notNull(),
		createdAt: integer("created_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.mailboxId, t.userEmail] }), index("idx_members_user").on(t.userEmail)],
);

/** Each user's settings for each extension. `secret` is ciphertext (see lib/crypto.ts). */
export const userExtensions = sqliteTable(
	"user_extensions",
	{
		userEmail: text("user_email").notNull(),
		extensionId: text("extension_id").notNull(),
		enabled: integer("enabled", { mode: "boolean" }).notNull(),
		/** JSON. */
		settings: text("settings").notNull(),
		secret: text("secret"),
		updatedAt: integer("updated_at").notNull(),
	},
	(t) => [primaryKey({ columns: [t.userEmail, t.extensionId] })],
);

/** A browser that asked for new-mail notifications (Web Push), and for which mailboxes. */
export const pushSubscriptions = sqliteTable(
	"push_subscriptions",
	{
		endpoint: text("endpoint").primaryKey(),
		userEmail: text("user_email").notNull(),
		p256dh: text("p256dh").notNull(),
		auth: text("auth").notNull(),
		/** JSON array of mailbox IDs. Access is checked again before every notification. */
		mailboxIds: text("mailbox_ids").notNull(),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(t) => [index("idx_push_user").on(t.userEmail)],
);

/**
 * Personal API tokens for scripts, agents and MCP clients. Only a SHA-256 hash of
 * the secret is stored; the token itself is shown once when it is created.
 */
export const apiTokens = sqliteTable(
	"api_tokens",
	{
		/** The middle part of `ttk_<id>_<secret>`. */
		id: text("id").primaryKey(),
		name: text("name").notNull(),
		userEmail: text("user_email").notNull(),
		/** JSON array of Scope. */
		scopes: text("scopes").notNull(),
		/** JSON array of mailbox IDs; empty means every mailbox the email can access. */
		mailboxIds: text("mailbox_ids").notNull(),
		secretHash: text("secret_hash").notNull(),
		createdBy: text("created_by").notNull(),
		createdAt: integer("created_at").notNull(),
		expiresAt: integer("expires_at"),
		lastUsedAt: integer("last_used_at"),
		lastUsedIp: text("last_used_ip"),
		revokedAt: integer("revoked_at"),
	},
	(t) => [index("idx_tokens_user").on(t.userEmail)],
);

/** Keys this install generates for itself (the VAPID key pair). */
export const serverKeys = sqliteTable("server_keys", {
	name: text("name").primaryKey(),
	/** JSON. */
	value: text("value").notNull(),
	createdAt: integer("created_at").notNull(),
});

export const REGISTRY_MIGRATIONS: readonly Migration[] = [
	{
		version: 1,
		name: "init",
		sql: `
			CREATE TABLE domains (
				domain TEXT PRIMARY KEY,
				created_at INTEGER NOT NULL
			);
			CREATE TABLE mailboxes (
				id TEXT PRIMARY KEY,
				address TEXT NOT NULL UNIQUE,
				domain TEXT NOT NULL REFERENCES domains(domain),
				display_name TEXT NOT NULL,
				created_at INTEGER NOT NULL
			);
			CREATE INDEX idx_mailboxes_domain ON mailboxes(domain);
			CREATE TABLE mailbox_members (
				mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
				user_email TEXT NOT NULL,
				role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
				created_at INTEGER NOT NULL,
				PRIMARY KEY (mailbox_id, user_email)
			);
			CREATE INDEX idx_members_user ON mailbox_members(user_email);
		`,
	},
	{
		version: 2,
		name: "user extensions",
		sql: `
			CREATE TABLE user_extensions (
				user_email TEXT NOT NULL,
				extension_id TEXT NOT NULL,
				enabled INTEGER NOT NULL,
				settings TEXT NOT NULL,
				secret TEXT,
				updated_at INTEGER NOT NULL,
				PRIMARY KEY (user_email, extension_id)
			) WITHOUT ROWID;
		`,
	},
	{
		version: 3,
		name: "push notifications",
		sql: `
			CREATE TABLE push_subscriptions (
				endpoint TEXT PRIMARY KEY,
				user_email TEXT NOT NULL,
				p256dh TEXT NOT NULL,
				auth TEXT NOT NULL,
				mailbox_ids TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL
			);
			CREATE INDEX idx_push_user ON push_subscriptions(user_email);
			CREATE TABLE server_keys (
				name TEXT PRIMARY KEY,
				value TEXT NOT NULL,
				created_at INTEGER NOT NULL
			);
		`,
	},
	{
		version: 4,
		name: "read-only delegates",
		// SQLite can't alter a CHECK constraint, so rebuild the table with "viewer" allowed.
		sql: `
			CREATE TABLE mailbox_members_new (
				mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
				user_email TEXT NOT NULL,
				role TEXT NOT NULL CHECK (role IN ('owner', 'member', 'viewer')),
				created_at INTEGER NOT NULL,
				PRIMARY KEY (mailbox_id, user_email)
			);
			INSERT INTO mailbox_members_new (mailbox_id, user_email, role, created_at)
				SELECT mailbox_id, user_email, role, created_at FROM mailbox_members;
			DROP TABLE mailbox_members;
			ALTER TABLE mailbox_members_new RENAME TO mailbox_members;
			CREATE INDEX idx_members_user ON mailbox_members(user_email);
		`,
	},
	{
		version: 5,
		name: "api tokens",
		sql: `
			CREATE TABLE api_tokens (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL,
				user_email TEXT NOT NULL,
				scopes TEXT NOT NULL,
				mailbox_ids TEXT NOT NULL,
				secret_hash TEXT NOT NULL,
				created_by TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				expires_at INTEGER,
				last_used_at INTEGER,
				last_used_ip TEXT,
				revoked_at INTEGER
			);
			CREATE INDEX idx_tokens_user ON api_tokens(user_email);
		`,
	},
];
