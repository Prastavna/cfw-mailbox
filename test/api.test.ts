import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { AuditEntry, DomainHealth, Me, Mailbox, UnifiedThreadPage } from "../shared/api";
import { APP_VERSION } from "../shared/version";
import { authenticate } from "../workers/auth/access";
import { handleInbound } from "../workers/email/inbound";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { getRegistry } from "../workers/registry/RegistryDO";
import { eml, inbound, makeMailbox } from "./helpers";

const BASE = "http://localhost";

function call(path: string, init?: RequestInit) {
	return exports.default.fetch(new Request(`${BASE}${path}`, init));
}

function post(path: string, body: unknown, method = "POST") {
	return call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

describe("health and auth", () => {
	it("serves /api/health without auth", async () => {
		const res = await call("/api/health");
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ ok: true, version: APP_VERSION });
	});

	it("identifies the dev user as admin", async () => {
		const res = await call("/api/me");
		expect(res.status).toBe(200);
		const me = await res.json<Me>();
		expect(me).toMatchObject({ email: "admin@example.test", isAdmin: true, mailboxes: [] });
	});

	it("refuses dev auth on a non-local host", async () => {
		const req = new Request("https://mail.example.com/api/me");
		await expect(authenticate(req, env)).rejects.toThrow(/only allowed on localhost/);
	});

	it("requires an Access token in access mode", async () => {
		const accessEnv = { ...env, AUTH_MODE: "access", ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "aud" };
		await expect(authenticate(new Request(`${BASE}/api/me`), accessEnv)).rejects.toThrow(/Missing Cloudflare Access token/);
	});

	it("fails closed when Access isn't configured", async () => {
		const accessEnv = { ...env, AUTH_MODE: "access", ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "" };
		await expect(authenticate(new Request(`${BASE}/api/me`), accessEnv)).rejects.toThrow(/not configured/);
	});

	it("rejects a forged Access token", async () => {
		const accessEnv = { ...env, AUTH_MODE: "access", ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "aud" };
		const req = new Request(`${BASE}/api/me`, { headers: { "Cf-Access-Jwt-Assertion": "not.a.jwt" } });
		await expect(authenticate(req, accessEnv)).rejects.toThrow(/Invalid or expired/);
	});
});

describe("admin: domains and mailboxes", () => {
	it("creates a domain, a mailbox and lists it for the owner", async () => {
		expect((await post("/api/admin/domains", { domain: "Example.COM" })).status).toBe(201);
		expect((await post("/api/admin/domains", { domain: "example.com" })).status).toBe(409);

		const res = await post("/api/admin/mailboxes", {
			address: "Hello@Example.com",
			displayName: "Hello",
			ownerEmail: "someone@elsewhere.test",
		});
		expect(res.status).toBe(201);
		const mailbox = await res.json<Mailbox>();
		expect(mailbox).toMatchObject({ address: "hello@example.com", domain: "example.com" });

		const registry = getRegistry(env);
		expect(await registry.mailboxesFor("someone@elsewhere.test", false)).toEqual([{ ...mailbox, role: "owner" }]);
		expect(await registry.mailboxesFor("stranger@elsewhere.test", false)).toEqual([]);
		expect((await registry.resolveAddress("HELLO@example.com"))?.id).toBe(mailbox.id);

		// A domain with mailboxes can't be removed.
		expect((await call("/api/admin/domains/example.com", { method: "DELETE" })).status).toBe(409);
	});

	it("refuses mailboxes on unknown domains and bad input", async () => {
		expect((await post("/api/admin/mailboxes", { address: "a@nowhere.test", displayName: "A" })).status).toBe(400);
		expect((await post("/api/admin/mailboxes", { address: "not-an-address", displayName: "A" })).status).toBe(400);
		expect((await post("/api/admin/domains", { domain: "bad domain" })).status).toBe(400);
	});

	it("manages members and enforces per-mailbox access", async () => {
		await post("/api/admin/domains", { domain: "team.test" });
		const mailbox = await (await post("/api/admin/mailboxes", { address: "ops@team.test", displayName: "Ops" })).json<Mailbox>();

		expect((await post(`/api/admin/mailboxes/${mailbox.id}/members`, { email: "Bob@team.test", role: "member" }, "PUT")).status).toBe(200);
		const registry = getRegistry(env);
		expect(await registry.roleFor(mailbox.id, "bob@team.test", false)).toBe("member");
		expect(await registry.roleFor(mailbox.id, "eve@team.test", false)).toBeNull();

		expect((await call(`/api/admin/mailboxes/${mailbox.id}/members/bob@team.test`, { method: "DELETE" })).status).toBe(204);
		expect(await registry.roleFor(mailbox.id, "bob@team.test", false)).toBeNull();
	});
});

describe("admin: audit log", () => {
	it("records directory changes, newest first, with the actor", async () => {
		const domain = `audit-${crypto.randomUUID().slice(0, 8)}.test`;
		expect((await post("/api/admin/domains", { domain })).status).toBe(201);
		const mailbox = await (
			await post("/api/admin/mailboxes", { address: `owner@${domain}`, displayName: "Owner" })
		).json<Mailbox>();
		expect((await post(`/api/admin/mailboxes/${mailbox.id}/members`, { email: "viewer@elsewhere.test", role: "viewer" }, "PUT")).status).toBe(200);
		expect((await call(`/api/admin/mailboxes/${mailbox.id}/members/viewer@elsewhere.test`, { method: "DELETE" })).status).toBe(204);

		const entries = await (await call("/api/admin/audit?limit=20")).json<AuditEntry[]>();
		expect(entries[0]).toMatchObject({
			action: "member.removed",
			actor: "admin@example.test",
			actorKind: "user",
			target: mailbox.id,
			detail: { email: "viewer@elsewhere.test" },
		});
		expect(entries.map((e) => e.action)).toEqual(
			expect.arrayContaining(["domain.added", "mailbox.created", "member.added", "member.removed"]),
		);
		expect(entries.find((e) => e.action === "domain.added")?.target).toBe(domain);
		expect(entries.every((e) => e.actor === "admin@example.test")).toBe(true);

		// A deleted domain keeps its audit trail.
		expect((await call(`/api/admin/mailboxes/${mailbox.id}`, { method: "DELETE" })).status).toBe(204);
		expect((await call(`/api/admin/domains/${domain}`, { method: "DELETE" })).status).toBe(204);
		const after = await (await call("/api/admin/audit?limit=1")).json<AuditEntry[]>();
		expect(after[0]).toMatchObject({ action: "domain.removed", target: domain });
	});
});

describe("admin: domain health", () => {
	it("turns receiving and catching on once they actually happen", async () => {
		const domain = `health-${crypto.randomUUID().slice(0, 8)}.test`;
		await post("/api/admin/domains", { domain });
		const mailbox = await (
			await post("/api/admin/mailboxes", { address: `hello@${domain}`, displayName: "Hello" })
		).json<Mailbox>();

		const find = async () => (await (await call("/api/admin/domains/health")).json<DomainHealth[]>()).find((h) => h.domain === domain)!;
		let health = await find();
		expect(health).toMatchObject({ mailboxCount: 1, aliasCount: 0, lastReceivedAt: null, lastSentAt: null });
		expect(health.checks.find((c) => c.id === "mailboxes")?.state).toBe("ok");
		expect(health.checks.find((c) => c.id === "receiving")?.state).toBe("info");
		expect(health.checks.find((c) => c.id === "catch_all")?.detail).toMatch(/rejected/);

		const { message } = inbound(eml({ to: mailbox.address, messageId: "health@sender.test", text: "Hi" }), mailbox.address);
		await handleInbound(message, env);

		health = await find();
		expect(health.lastReceivedAt).not.toBeNull();
		expect(health.checks.find((c) => c.id === "receiving")?.state).toBe("ok");

		expect((await post(`/api/admin/domains/${domain}/catch-all`, { mailboxId: mailbox.id }, "PUT")).status).toBe(200);
		health = await find();
		expect(health.checks.find((c) => c.id === "catch_all")).toMatchObject({ state: "ok", detail: `Goes to ${mailbox.address}.` });
	});
});

describe("unified inbox and search", () => {
	it("merges accessible mailboxes, searches them, and pages without gaps", async () => {
		const first = await makeMailbox();
		const second = await makeMailbox();
		const deliver = async (mb: Mailbox, messageId: string, subject: string) => {
			const { message } = inbound(eml({ to: mb.address, messageId, subject, text: subject }), mb.address);
			await handleInbound(message, env);
		};
		await deliver(first, "uni-1@sender.test", "Unified alpha");
		await deliver(second, "uni-2@sender.test", "Unified beta");

		const page = await (await call("/api/unified/threads?label=INBOX&limit=50")).json<UnifiedThreadPage>();
		const ours = page.threads.filter((t) => t.mailboxId === first.id || t.mailboxId === second.id);
		expect(ours).toHaveLength(2);
		expect(new Set(ours.map((t) => t.mailboxId))).toEqual(new Set([first.id, second.id]));
		expect(ours.find((t) => t.mailboxId === second.id)).toMatchObject({ mailboxAddress: second.address, subject: "Unified beta" });

		const search = await (
			await call(`/api/unified/threads?q=${encodeURIComponent("subject:Unified")}&limit=50`)
		).json<UnifiedThreadPage>();
		expect(search.threads.filter((t) => t.mailboxId === first.id || t.mailboxId === second.id)).toHaveLength(2);

		const one = await (await call("/api/unified/threads?label=INBOX&limit=1")).json<UnifiedThreadPage>();
		expect(one.threads).toHaveLength(1);
		expect(one.nextCursor).not.toBeNull();
		const two = await (
			await call(`/api/unified/threads?label=INBOX&limit=1&cursor=${encodeURIComponent(one.nextCursor!)}`)
		).json<UnifiedThreadPage>();
		expect(two.threads[0]?.id).not.toBe(one.threads[0]?.id);
	});
});

describe("mailbox storage", () => {
	it("seeds Gmail-style system labels", async () => {
		const ids = (await getMailbox(env, crypto.randomUUID()).listLabels()).map((l) => l.id);
		expect(ids).toEqual(expect.arrayContaining(["INBOX", "SENT", "DRAFT", "SPAM", "TRASH", "STARRED", "IMPORTANT", "UNREAD"]));
	});

	it("hides mailboxes the user can't access", async () => {
		expect((await call(`/api/mailboxes/${crypto.randomUUID()}/labels`)).status).toBe(404);
	});
});
