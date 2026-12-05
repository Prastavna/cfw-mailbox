import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { AuditEntry } from "../shared/api";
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
		expect(failed).toMatchObject({ target: "/api/admin/domains", detail: expect.objectContaining({ method: "POST", status: 400 }) });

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
});
