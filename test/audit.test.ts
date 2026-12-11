import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { AuditEntry } from "../shared/api";
import { api } from "../workers/api";
import { getRegistry } from "../workers/registry/RegistryDO";
import { makeMailbox } from "./helpers";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();

describe("audit coverage and filters", () => {
	it("records mailbox settings, labels, filters, exports and failed admin actions, then filters and exports them", async () => {
		const mailbox = await makeMailbox();
		await send(`/api/mailboxes/${mailbox.id}/settings`, { signature: "audited", undoSendSeconds: 5 }, "PATCH");
		const label = await (await send(`/api/mailboxes/${mailbox.id}/labels`, { name: "Audited", color: "#123456" })).json<{ id: string }>();
		await send(`/api/mailboxes/${mailbox.id}/filters`, { query: "from:audit@example.test", actions: { star: true } });
		expect((await call(`/api/mailboxes/${mailbox.id}/export.mbox`)).status).toBe(200);
		// A bad admin request is a failed action, and is recorded with its reason.
		expect((await send("/api/admin/domains", { domain: "not a domain" })).status).toBe(400);

		const all = await get<AuditEntry[]>("/api/admin/audit?limit=200");
		expect(all.some((entry) => entry.action === "mailbox.settings" && entry.target === mailbox.id)).toBe(true);
		expect(all.some((entry) => entry.action === "label.created" && entry.target === label.id)).toBe(true);
		expect(all.some((entry) => entry.action === "filter.created" && entry.target !== "")).toBe(true);
		expect(all.some((entry) => entry.action === "mail.exported" && entry.target === mailbox.id)).toBe(true);
		const failed = all.find((entry) => entry.action === "admin.failed");
		expect(failed).toMatchObject({ target: "/api/admin", detail: expect.objectContaining({ method: "POST", status: 400 }) });

		const labelsOnly = await get<AuditEntry[]>(`/api/admin/audit?action=label.created&target=${label.id}`);
		expect(labelsOnly).toHaveLength(1);
		expect(labelsOnly[0]!.action).toBe("label.created");

		const byQuery = await get<AuditEntry[]>(`/api/admin/audit?q=${encodeURIComponent("shop-not-here")}`);
		expect(byQuery).toHaveLength(0);

		const csv = await call(`/api/admin/audit/export?action=label.created&format=csv`);
		expect(csv.status).toBe(200);
		expect(csv.headers.get("content-type")).toContain("text/csv");
		const text = await csv.text();
		expect(text.split("\r\n")[0]).toBe('"createdAt","action","actor","actorKind","actorToken","target","detail"');
		expect(text).toContain('"label.created"');

		const json = await call(`/api/admin/audit/export?action=label.created&format=json`);
		expect(json.status).toBe(200);
		expect((await json.json<AuditEntry[]>()).every((entry) => entry.action === "label.created")).toBe(true);
	});

	it("collapses a refusal flood to one row per actor and route class", async () => {
		const stranger = `stranger-${crypto.randomUUID().slice(0, 8)}@example.test`;
		const as = (path: string) =>
			api.fetch(new Request(`${BASE}${path}`), { ...env, DEV_USER_EMAIL: stranger } as Env);
		for (let i = 0; i < 5; i++) {
			expect((await as("/api/admin/domains")).status).toBe(403);
			expect((await as(`/api/admin/mailboxes/probe-${i}`)).status).toBe(403);
		}
		const rows: AuditEntry[] = await getRegistry(env).listAudit(1000);
		const denials = rows.filter((row) => row.action === "admin.denied" && row.actor === stranger);
		expect(denials).toHaveLength(1);
		expect(denials[0]!.target).toBe("/api/admin");
	});

	it("prunes refusals before directory changes", async () => {
		await runInDurableObject(getRegistry(env), (_instance, state) => {
			// A flood of old refusal rows, as a caller-triggered loop would write.
			state.storage.sql.exec(
				`WITH RECURSIVE seq(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM seq WHERE x < 6000)
				 INSERT INTO audit_log (id, action, actor, actor_kind, actor_token, target, detail, category, created_at)
				 SELECT 'flood-' || x, 'admin.denied', 'flood@example.test', 'user', NULL, '/api/admin', NULL, 'refusal', x
				 FROM seq`,
			);
		});
		await getRegistry(env).recordAudit({
			action: "domain.added",
			actor: "admin@example.test",
			actorKind: "user",
			target: "survivor.test",
		});
		const rows: AuditEntry[] = await getRegistry(env).listAudit(5000);
		expect(rows.some((row) => row.action === "domain.added" && row.target === "survivor.test")).toBe(true);
		expect(rows.filter((row) => row.action === "admin.denied").length).toBeLessThanOrEqual(5000);
	});

	it("always stores valid JSON and keeps reading past a malformed legacy row", async () => {
		// A large detail is clipped into valid JSON rather than sliced mid-string.
		await getRegistry(env).recordAudit({
			action: "backup.settings",
			actor: "admin@example.test",
			actorKind: "user",
			target: "big-detail",
			detail: { big: "x".repeat(20_000), list: Array.from({ length: 200 }, (_, i) => i) },
		});
		const entries: AuditEntry[] = await getRegistry(env).listAudit(200);
		const big = entries.find((entry) => entry.target === "big-detail");
		const bigText = typeof big?.detail?.big === "string" ? big.detail.big : "";
		expect(bigText.length).toBeLessThanOrEqual(513);
		expect(Array.isArray(big?.detail?.list) ? big.detail.list : []).toHaveLength(20);

		// A row written before the fix (or by another writer) with broken JSON must
		// not take the whole log down.
		await runInDurableObject(getRegistry(env), (_instance, state) => {
			state.storage.sql.exec(
				`INSERT INTO audit_log (id, action, actor, actor_kind, actor_token, target, detail, created_at)
				 VALUES ('broken-row', 'admin.failed', 'admin@example.test', 'user', NULL, 'broken-target', '{"oops":', ?)`,
				Date.now() + 1000,
			);
		});
		const all = await get<AuditEntry[]>("/api/admin/audit?limit=200");
		expect(all.some((entry) => entry.target === "broken-target")).toBe(true);
		expect(all.find((entry) => entry.target === "broken-target")?.detail).toMatchObject({ unparsed: expect.any(String) });
	});
});
