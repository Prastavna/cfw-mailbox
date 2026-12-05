import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Alias, BackupData, CreateApiTokenResponse, Domain, Mailbox, Member, RestoreResult } from "../shared/api";
import { getRegistry } from "../workers/registry/RegistryDO";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();

describe("directory backup and restore", () => {
	it("exports, reports a dry run, restores, and then skips what exists", async () => {
		const domain = `backup-${crypto.randomUUID().slice(0, 8)}.test`;
		await send("/api/admin/domains", { domain });
		const mailbox = await (await send("/api/admin/mailboxes", { address: `hello@${domain}`, displayName: "Hello" })).json<Mailbox>();
		const alias = `team@${domain}`;
		const createdAlias = await (
			await send("/api/admin/aliases", { address: alias, mailboxId: mailbox.id, displayName: "Hello Team" })
		).json<Alias>();
		expect(createdAlias.displayName).toBe("Hello Team");
		expect((await send(`/api/admin/mailboxes/${mailbox.id}/members`, { email: "owner@elsewhere.test", role: "member" }, "PUT")).status).toBe(200);
		const webhook = await (
			await send("/api/webhooks", { name: "Backup hook", url: "https://hooks.example.test/events", events: ["message.received"] })
		).json<{ endpoint: { id: string } }>();

		const backup = await get<BackupData>("/api/admin/backup");
		expect(backup).toMatchObject({ format: "cfw-mailbox-backup", version: 1 });
		expect(backup.mailboxes.find((m) => m.id === mailbox.id)).toMatchObject({ address: mailbox.address, domain });
		expect(backup.aliases.find((a) => a.address === alias)).toMatchObject({ displayName: "Hello Team" });
		expect(backup.members.find((m) => m.mailboxId === mailbox.id)).toMatchObject({ userEmail: "owner@elsewhere.test", role: "member" });
		expect(backup.webhooks.find((w) => w.id === webhook.endpoint.id)).toMatchObject({ name: "Backup hook", enabled: true });

		// Wipe the directory the way an operator would before restoring it.
		expect((await call(`/api/webhooks/${webhook.endpoint.id}`, { method: "DELETE" })).status).toBe(204);
		expect((await call(`/api/admin/mailboxes/${mailbox.id}`, { method: "DELETE" })).status).toBe(204);
		expect((await call(`/api/admin/domains/${domain}`, { method: "DELETE" })).status).toBe(204);
		const registry = getRegistry(env);
		expect(await registry.getMailbox(mailbox.id)).toBeNull();
		expect((await registry.listDomains()).some((d) => d.domain === domain)).toBe(false);

		const preview = await (
			await send("/api/admin/backup/restore", { dryRun: true, backup })
		).json<RestoreResult>();
		expect(preview).toMatchObject({
			dryRun: true,
			summary: { domains: 1, mailboxes: 1, aliases: 1, members: 1, webhooks: 1, skipped: 0 },
		});
		expect(await registry.getMailbox(mailbox.id)).toBeNull();

		const restored = await (
			await send("/api/admin/backup/restore", { dryRun: false, backup })
		).json<RestoreResult>();
		expect(restored).toMatchObject({
			dryRun: false,
			summary: { domains: 1, mailboxes: 1, aliases: 1, members: 1, webhooks: 1, skipped: 0 },
		});
		const restoredMailbox = await registry.getMailbox(mailbox.id);
		expect(restoredMailbox).toMatchObject({ address: mailbox.address, domain, displayName: "Hello" });
		expect(restoredMailbox?.aliasNames).toEqual({ [alias]: "Hello Team" });
		expect(await registry.listMembers(mailbox.id)).toEqual<Member[]>([
			expect.objectContaining({ mailboxId: mailbox.id, userEmail: "owner@elsewhere.test", role: "member" }),
		]);
		expect(await registry.getWebhookEndpoint(webhook.endpoint.id)).toMatchObject({ name: "Backup hook", enabled: true });
		expect((await registry.listDomains()).find((d: Domain) => d.domain === domain)).toBeTruthy();

		const again = await (
			await send("/api/admin/backup/restore", { dryRun: false, backup })
		).json<RestoreResult>();
		expect(again.summary).toMatchObject({ domains: 0, mailboxes: 0, aliases: 0, members: 0, webhooks: 0, skipped: 5 });

		const audit = await get<{ action: string; target: string }[]>("/api/admin/audit?limit=1");
		expect(audit[0]).toMatchObject({ action: "backup.restored", target: "directory" });
	});

	it("refuses a backup that points outside itself, and never exports tokens", async () => {
		const token = await (
			await send("/api/tokens", { name: "Not in a backup", email: "admin@example.test", scopes: ["mail:read"] })
		).json<CreateApiTokenResponse>();
		const backup = await get<BackupData>("/api/admin/backup");
		expect(JSON.stringify(backup)).not.toContain(token.token);
		expect(backup).not.toHaveProperty("tokens");

		const broken = { ...backup, mailboxes: backup.mailboxes.map((m) => ({ ...m, domain: "not-in-the-backup.test" })) };
		expect((await send("/api/admin/backup/restore", { dryRun: true, backup: broken })).status).toBe(400);
	});
});
