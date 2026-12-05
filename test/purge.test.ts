import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { handleInbound } from "../workers/email/inbound";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { getRegistry } from "../workers/registry/RegistryDO";
import { eml, inbound, makeMailbox, PNG } from "./helpers";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));

describe("deleting a mailbox", () => {
	it("erases its R2 objects and Durable Object storage when the alarm runs", async () => {
		const mb = await makeMailbox();
		const { message, rejected } = inbound(
			eml({
				to: mb.address,
				subject: "Keep this",
				messageId: "purge@sender.test",
				text: "A body",
				html: "<p>A body</p>",
				attachments: [{ filename: "note.txt", mimeType: "text/plain", content: PNG }],
			}),
			mb.address,
		);
		await handleInbound(message, env);
		expect(rejected).toEqual([]);

		const prefix = `mailboxes/${mb.id}/`;
		expect((await env.BUCKET.list({ prefix })).objects.length).toBeGreaterThan(0);

		expect((await call(`/api/admin/mailboxes/${mb.id}`, { method: "DELETE" })).status).toBe(204);
		expect(await getRegistry(env).getMailbox(mb.id)).toBeNull();

		// The registry alarm drives the purge, then drops the tombstone. Calling
		// the same method directly keeps the test independent of alarm timing.
		await getRegistry(env).purgeDeletedMailboxes();
		expect((await env.BUCKET.list({ prefix })).objects).toEqual([]);
		// The tombstone is gone too, so a later alarm has nothing left to retry.
		const left = await runInDurableObject(getRegistry(env), (_instance, state) =>
			state.storage.sql.exec("SELECT id FROM deleted_mailboxes").toArray(),
		);
		expect(left).toEqual([]);
	});

	it("also erases imported files that were never processed", async () => {
		const mb = await makeMailbox();
		const key = `imports/${mb.id}/imp-pending/mail.zip`;
		await env.BUCKET.put(key, new Uint8Array([1, 2, 3]));
		await runInDurableObject(getMailbox(env, mb.id), (_instance, state) =>
			state.storage.sql.exec(
				`INSERT INTO imports (id, kind, filename, r2_key, size, status, imported, skipped, failed, created_at, updated_at)
				 VALUES ('imp-pending', 'zip', 'mail.zip', ?, 3, 'uploading', 0, 0, 0, 0, 0)`,
				key,
			),
		);

		expect((await call(`/api/admin/mailboxes/${mb.id}`, { method: "DELETE" })).status).toBe(204);
		await getRegistry(env).purgeDeletedMailboxes();
		expect((await env.BUCKET.list({ prefix: `imports/${mb.id}/` })).objects).toEqual([]);
	});
});
