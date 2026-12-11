import { env } from "cloudflare:workers";
import { createExecutionContext, runDurableObjectAlarm } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { AuditEntry, Mailbox } from "../shared/api";
import { importApi } from "../workers/api/import";
import { tokensMatch } from "../workers/lib/crypto";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { getRegistry } from "../workers/registry/RegistryDO";
import { makeMailbox } from "./helpers";

const TOKEN = "a".repeat(16) + crypto.randomUUID().replace(/-/g, "");
const DAY = 24 * 60 * 60 * 1000;

function importCall(path: string, token: string | undefined, header: string | undefined, body?: unknown) {
	const headers = new Headers({ "content-type": "application/json" });
	if (header !== undefined) headers.set("X-Import-Token", header);
	const request = new Request(`http://localhost/internal/import${path}`, {
		method: body === undefined ? "GET" : "POST",
		headers,
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	return importApi.fetch(request, { ...env, IMPORT_TOKEN: token as string }, createExecutionContext());
}

describe("tokensMatch", () => {
	it("matches only the exact token", async () => {
		expect(await tokensMatch("secret-token", "secret-token")).toBe(true);
		expect(await tokensMatch("secret-tokeN", "secret-token")).toBe(false);
		expect(await tokensMatch("secret", "secret-token")).toBe(false);
		expect(await tokensMatch("", "")).toBe(false);
	});
});

describe("import endpoint", () => {
	it("doesn't exist when IMPORT_TOKEN is unset", async () => {
		expect((await importCall("/stats", undefined, "")).status).toBe(404);
		expect((await importCall("/stats", "", "")).status).toBe(404);
	});

	it("is disabled when IMPORT_TOKEN is too short", async () => {
		expect((await importCall("/stats", "short-token", "short-token")).status).toBe(404);
	});

	it("refuses a wrong or missing token", async () => {
		expect((await importCall("/stats", TOKEN, undefined)).status).toBe(403);
		expect((await importCall("/stats", TOKEN, TOKEN.slice(0, -1) + "!")).status).toBe(403);
	});

	it("accepts the right token", async () => {
		expect((await importCall("/stats", TOKEN, TOKEN)).status).toBe(200);
	});

	it("records the domain and mailbox it creates", async () => {
		const domain = `imp${crypto.randomUUID().slice(0, 8)}.test`;
		const res = await importCall("/mailbox", TOKEN, TOKEN, { address: `drop@${domain}`, displayName: "Drop" });
		expect(res.status).toBe(201);
		const mailbox = await res.json<Mailbox>();
		const rows: AuditEntry[] = await getRegistry(env).listAudit(200);
		expect(rows.find((row) => row.action === "domain.added" && row.target === domain)).toMatchObject({ actorKind: "machine" });
		expect(rows.find((row) => row.action === "mailbox.created" && row.target === mailbox.id)).toMatchObject({
			actorKind: "machine",
		});
	});

	it("gives imported Trash and Spam a fresh 30 days instead of purging old mail at once", async () => {
		const mb = await makeMailbox();
		const longAgo = Date.now() - 400 * DAY;
		for (const [id, label] of [
			["old-trash", "TRASH"],
			["old-spam", "SPAM"],
		] as const) {
			const res = await importCall("/message", TOKEN, TOKEN, {
				mailboxId: mb.id,
				id,
				labels: [label],
				sentAt: longAgo,
				receivedAt: longAgo,
				from: { name: "Old", address: "old@sender.test" },
				to: [{ name: "", address: mb.address }],
				subject: `Imported ${label}`,
				text: "From last year",
			});
			expect(res.status).toBe(200);
		}

		const stub = getMailbox(env, mb.id);
		// The import schedules the cleanup alarm; run it now, as if its time had come.
		expect(await runDurableObjectAlarm(stub)).toBe(true);

		const count = async (labelId: string) => (await stub.listThreads({ labelId, limit: 50 })).threads.length;
		expect(await count("TRASH")).toBe(1);
		expect(await count("SPAM")).toBe(1);
	});
});
