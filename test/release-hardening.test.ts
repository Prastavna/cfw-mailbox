import { env, exports } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AttachmentInfo, DraftDetail, Mailbox, MessageDelivery } from "../shared/api";
import type { WebhookEvent } from "../shared/webhooks";
import { buildMime } from "../workers/email/mime";
import { transport } from "../workers/email/outbound";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { getRegistry } from "../workers/registry/RegistryDO";
import { eml, inbound, makeMailbox, PNG } from "./helpers";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();

let providerId = "";
const realSend = transport.send;
beforeEach(() => {
	providerId = `<provider-${crypto.randomUUID()}@cfw.test>`;
	transport.send = async () => ({ messageId: providerId });
});
afterEach(() => {
	transport.send = realSend;
});

async function sentWithAttachment(): Promise<{ mb: Mailbox; api: string; draft: DraftDetail; attachment: AttachmentInfo }> {
	const mb = await makeMailbox();
	const api = `/api/mailboxes/${mb.id}`;
	await send(`${api}/settings`, { undoSendSeconds: 0 }, "PATCH");
	const created = await send(`${api}/drafts`, {
		to: [{ name: "Bob", address: "bob@else.test" }],
		subject: "Files",
		html: "<p>See attached.</p>",
	});
	const draft = await created.json<DraftDetail>();
	const uploaded = await call(`${api}/drafts/${draft.id}/attachments?filename=${encodeURIComponent("pic.png")}`, {
		method: "POST",
		headers: { "content-type": "image/png" },
		body: PNG,
	});
	const attachment = await uploaded.json<AttachmentInfo>();
	expect((await send(`${api}/drafts/${draft.id}/send`, {})).status).toBe(200);
	return { mb, api, draft, attachment };
}

describe("1.0 hardening", () => {
	it("keeps cid images in multipart/related", () => {
		const raw = new TextDecoder().decode(
			buildMime({
				from: { name: "Me", address: "me@example.test" },
				to: [{ name: "", address: "bob@example.test" }],
				cc: [],
				bcc: [],
				replyTo: [],
				subject: "Picture",
				date: Date.now(),
				messageId: "m@example.test",
				inReplyTo: null,
				references: [],
				text: "See the picture.",
				html: '<p>See <img src="cid:logo@x"></p>',
				attachments: [
					{ filename: "logo.png", mimeType: "image/png", disposition: "inline", contentId: "logo@x", content: PNG },
					{ filename: "notes.txt", mimeType: "text/plain", disposition: "attachment", contentId: null, content: new TextEncoder().encode("notes") },
				],
			}),
		);
		expect(raw).toContain("multipart/related");
		expect(raw).toContain("Content-ID: <logo@x>");
		expect(raw).toContain("multipart/mixed");
	});

	it("records a sent attachment download in the ledger", async () => {
		const { api, draft, attachment } = await sentWithAttachment();
		expect((await call(`${api}/messages/${draft.id}/attachments/${attachment.id}`)).status).toBe(200);
		const delivery = await get<MessageDelivery>(`${api}/messages/${draft.id}/delivery`);
		expect(delivery.events.find((event) => event.type === "attachment_downloaded")).toMatchObject({
			source: "download",
			messageId: draft.id,
		});
	});

	it("prunes delivery events older than the analytics window", async () => {
		const { mb, api, draft } = await sentWithAttachment();
		const stub = getMailbox(env, mb.id);
		await stub.recordProviderEvent({
			messageId: draft.id,
			type: "delivered",
			recipient: "bob@else.test",
			errorCause: null,
			errorDetail: null,
			metadata: { test: true },
			occurredAt: Date.now() - 200 * 24 * 60 * 60 * 1000,
			dedupeKey: "old-delivery",
		});
		await runDurableObjectAlarm(stub);
		const delivery = await get<MessageDelivery>(`${api}/messages/${draft.id}/delivery`);
		expect(delivery.events.some((event) => event.metadata?.test === true)).toBe(false);
		expect(delivery.events.some((event) => event.type === "queued")).toBe(true);
	});

	it("reports readiness for the directory, R2 and Email Service", async () => {
		const health = await get<{ ok: boolean; checks: { name: string; ok: boolean }[] }>("/api/admin/health");
		expect(health.ok).toBe(true);
		expect(health.checks.map((check) => check.name)).toEqual(["directory", "r2", "email-service"]);
		expect(health.checks.every((check) => check.ok)).toBe(true);
	});

	it("keeps pending webhook deliveries and marks an overflow failed instead of dropping it", async () => {
		const registry = getRegistry(env);
		await registry.pauseWebhookDeliveries(true);
		const endpoint = await registry.createWebhookEndpoint({
			name: "Overflow",
			url: "https://hooks.example.test/events",
			events: ["message.received"],
			mailboxIds: [],
			secret: "test-webhook-secret",
			createdBy: "admin@example.test",
		});
		try {
			const events: WebhookEvent[] = Array.from({ length: 1200 }, (_, i) => ({
				id: `evt_overflow_${i}`,
				type: "message.received",
				created_at: Date.now(),
				mailbox: "mailbox",
				data: { id: `m${i}`, thread_id: "t", from: "a@example.test", from_name: "", to: [], cc: [], subject: "x", snippet: "", has_attachments: false, labels: ["INBOX"], folder: "inbox", spam: false },
			}));
			await registry.enqueueWebhookEvents("mailbox", events);
			await runInDurableObject(registry, (_, state) => {
				const rows = state.storage.sql
					.exec<{ status: string; n: number }>(
						"SELECT status, COUNT(*) AS n FROM webhook_deliveries WHERE endpoint_id = ? GROUP BY status",
						endpoint.id,
					)
					.toArray();
				const counts = Object.fromEntries(rows.map((row) => [row.status, row.n]));
				expect(counts.pending).toBe(1000);
				expect(counts.failed).toBe(200);
			});
		} finally {
			await registry.deleteWebhookEndpoint(endpoint.id);
			await registry.pauseWebhookDeliveries(false);
		}
	});

	it("bounds a snapshot to the rows that existed when it started", async () => {
		const mb = await makeMailbox();
		const deliver = async (subject: string) => {
			const { message } = inbound(eml({ to: mb.address, subject, text: subject }), mb.address);
			await (await import("../workers/email/inbound")).handleInbound(message, env);
		};
		await deliver("Before");
		const stub = getMailbox(env, mb.id);
		const cutoff = await runInDurableObject(stub, (_, state) =>
			state.storage.sql.exec<{ r: number | null }>("SELECT MAX(rowid) AS r FROM messages").one().r ?? 0,
		);
		await deliver("After");
		const page = await stub.exportPage(0, 100, undefined, cutoff);
		expect(page.items.map((item) => item.source.subject)).toEqual(["Before"]);
	});
});
