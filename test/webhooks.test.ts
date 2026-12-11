import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CreateApiTokenResponse, DraftDetail, Mailbox } from "../shared/api";
import { checkOutboundUrl } from "../shared/outbound-url";
import type {
	CreateWebhookResponse,
	WebhookDelivery,
	WebhookEndpoint,
	WebhookEvent,
	WebhookTestResult,
} from "../shared/webhooks";
import { handleInbound } from "../workers/email/inbound";
import { transport } from "../workers/email/outbound";
import { getMailbox, OUTBOX_RETENTION_MS, type IngestInput } from "../workers/mailbox/MailboxDO";
import { getRegistry } from "../workers/registry/RegistryDO";
import {
	nextFailureState,
	WEBHOOK_RETRY_DELAYS_MS,
	webhookSignature,
} from "../workers/webhooks/delivery";
import { webhookEnqueue } from "../workers/webhooks/registry-client";
import { webhookTransport } from "../workers/webhooks/transport";
import { eml, inbound, makeMailbox } from "./helpers";

const BASE = "http://localhost";
const ADMIN = env.ADMIN_EMAILS.split(",")[0]!;

const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();
const asToken = (token: string) => ({ authorization: `Bearer ${token}` });

let outbox: EmailMessageBuilder[] = [];
let failSend: { code: string; message: string } | null = null;
const realSend = transport.send;

beforeEach(async () => {
	outbox = [];
	failSend = null;
	transport.send = async (_env, message) => {
		if (failSend) throw Object.assign(new Error(failSend.message), { code: failSend.code });
		outbox.push(message);
		return { messageId: `<webhook-${outbox.length}@cfw.test>` };
	};
	// The alarm would race the explicit attempts below; the real paths are identical.
	await getRegistry(env).pauseWebhookDeliveries(true);
});

afterEach(() => {
	transport.send = realSend;
});

/** A raw inbound message handed to the real inbound pipeline. */
async function deliverMail(mailbox: Mailbox, options: { subject?: string; from?: string; extraHeaders?: string[] } = {}) {
	const raw = eml({
		to: mailbox.address,
		subject: options.subject ?? "Hello",
		from: options.from ?? "Alice <alice@sender.test>",
		text: `A short preview. ${"x".repeat(400)} TAIL_MARKER_NOT_IN_SNIPPET`,
		extraHeaders: options.extraHeaders,
	});
	const { message, rejected } = inbound(raw, mailbox.address);
	await handleInbound(message, env);
	expect(rejected).toEqual([]);
}

async function createEndpoint(input: Record<string, unknown> = {}): Promise<CreateWebhookResponse> {
	const res = await send("/api/webhooks", {
		name: "Test endpoint",
		url: "https://hooks.example.test/mail",
		events: ["message.received"],
		...input,
	});
	expect(res.status).toBe(201);
	return res.json<CreateWebhookResponse>();
}

async function newToken(scopes: string[], mailboxIds: string[] = []): Promise<CreateApiTokenResponse> {
	const res = await send("/api/tokens", { name: "Webhook test token", email: ADMIN, scopes, mailboxIds });
	expect(res.status).toBe(201);
	return res.json<CreateApiTokenResponse>();
}

const eventsOf = async (mailbox: Mailbox) => (await getMailbox(env, mailbox.id).eventsSince(0)).events;

/** Replaces the registry hand-off until the returned function is called. */
function breakEnqueue(): () => void {
	const real = webhookEnqueue.send;
	webhookEnqueue.send = async () => {
		throw new Error("the directory is unreachable");
	};
	return () => {
		webhookEnqueue.send = real;
	};
}

describe("signing", () => {
	it("matches a known HMAC vector", async () => {
		// printf '%s' '1700000000.{"hello":"world"}' | openssl dgst -sha256 -hmac 'whsec_test_0123456789abcdef'
		const signature = await webhookSignature("whsec_test_0123456789abcdef", 1_700_000_000, '{"hello":"world"}');
		expect(signature).toBe("2696427d2a5a6419cb9a96e88cd24bfda2f7e6030505dfe4a27fb65cc17b43e9");
	});

	it("signs the timestamp with the body, so neither can be swapped", async () => {
		const secret = "whsec_test_0123456789abcdef";
		const one = await webhookSignature(secret, 1_700_000_000, '{"a":1}');
		expect(await webhookSignature(secret, 1_700_000_001, '{"a":1}')).not.toBe(one);
		expect(await webhookSignature(secret, 1_700_000_000, '{"a":2}')).not.toBe(one);
	});
});

describe("the URL guard", () => {
	it("refuses private hosts, literals and other schemes", () => {
		const refused = [
			"http://example.com/hook",
			"https://127.0.0.1/hook",
			"https://169.254.169.254/latest/meta-data",
			"https://localhost/hook",
			"https://localhost./hook",
			"https://mail.internal/hook",
			`https://${["hooks", "workers", "dev"].join(".")}/mail`,
			"https://10.0.0.5/hook",
			"https://[::1]/hook",
			"https://example.com:8443/hook",
			"https://user:pass@example.com/hook",
		];
		for (const url of refused) expect(checkOutboundUrl(url), url).toMatchObject({ ok: false });
	});

	it("refuses this deployment's own host", () => {
		expect(checkOutboundUrl("https://mail.example.com/hook", { appOrigin: "https://mail.example.com" })).toMatchObject({
			ok: false,
		});
		expect(checkOutboundUrl("https://mail.example.com/hook", { appOrigin: "https://mail.example.com" })).toMatchObject({
			ok: false,
		});
		// A self host given without a scheme is still recognised.
		expect(checkOutboundUrl("https://box.example.test/hook", { selfHosts: ["box.example.test"] })).toMatchObject({ ok: false });
		// Including the trailing-dot form.
		expect(checkOutboundUrl("https://mail.example.com./hook", { appOrigin: "https://mail.example.com" })).toMatchObject({
			ok: false,
		});
	});

	it("accepts a public https endpoint", () => {
		const checked = checkOutboundUrl("https://hooks.example.test/mail?team=1");
		expect(checked).toMatchObject({ ok: true });
		if (checked.ok) expect(checked.url.toString()).toBe("https://hooks.example.test/mail?team=1");
	});

	it("is enforced when an endpoint is created", async () => {
		expect((await send("/api/webhooks", { name: "Bad", url: "http://example.com/hook", events: ["message.received"] })).status).toBe(400);
		expect((await send("/api/webhooks", { name: "Bad", url: "https://127.0.0.1/hook", events: ["message.received"] })).status).toBe(400);
	});
});

describe("creating endpoints", () => {
	it("returns the secret once and never stores it in the clear", async () => {
		const created = await createEndpoint();
		expect(created.secret).toMatch(/^[0-9a-f]{64}$/);

		const listed = await get<WebhookEndpoint[]>("/api/webhooks");
		expect(JSON.stringify(listed)).not.toContain(created.secret);
		expect(JSON.stringify(listed)).not.toContain("secret_sealed");

		const sealed = await runInDurableObject(getRegistry(env), (_instance, state) =>
			state.storage.sql
				.exec<{ secret_sealed: string }>("SELECT secret_sealed FROM webhook_endpoints WHERE id = ?", created.endpoint.id)
				.one().secret_sealed,
		);
		expect(sealed).not.toContain(created.secret);
		expect(await getRegistry(env).getWebhookSecret(created.endpoint.id)).toBe(created.secret);
	});

	it("validates events, mailboxes and admin access", async () => {
		expect((await send("/api/webhooks", { name: "None", url: "https://hooks.example.test/x", events: [] })).status).toBe(400);
		expect(
			(await send("/api/webhooks", {
				name: "Bogus",
				url: "https://hooks.example.test/x",
				events: ["message.received"],
				mailboxIds: ["missing"],
			})).status,
		).toBe(400);
		expect((await send("/api/webhooks", { name: "", url: "https://hooks.example.test/x", events: ["message.received"] })).status).toBe(400);

		const readOnly = await newToken(["mail:read"]);
		expect((await call("/api/webhooks", { headers: asToken(readOnly.token) })).status).toBe(403);

		const manager = await newToken(["webhooks:manage"]);
		expect((await call("/api/webhooks", { headers: asToken(manager.token) })).status).toBe(200);
	});

	it("keeps a mailbox-limited token inside its own webhook scope", async () => {
		const mine = await makeMailbox();
		const other = await makeMailbox();
		const limited = await newToken(["webhooks:manage"], [mine.id]);
		const auth = { ...asToken(limited.token), "content-type": "application/json" };
		const body = (mailboxIds: string[]) =>
			JSON.stringify({
				name: "Scoped",
				url: "https://hooks.example.test/scoped",
				events: ["message.received"],
				mailboxIds,
			});

		expect((await call("/api/webhooks", { method: "POST", headers: auth, body: body([other.id]) })).status).toBe(403);
		expect((await call("/api/webhooks", { method: "POST", headers: auth, body: body([]) })).status).toBe(403);
		const created = await call("/api/webhooks", { method: "POST", headers: auth, body: body([mine.id]) });
		expect(created.status).toBe(201);

		// An endpoint covering another mailbox is invisible and unusable.
		const foreign = await createEndpoint({ name: "Foreign", mailboxIds: [other.id] });
		expect((await call(`/api/webhooks/${foreign.endpoint.id}`, { headers: asToken(limited.token) })).status).toBe(404);
		expect((await call(`/api/webhooks/${foreign.endpoint.id}`, { method: "DELETE", headers: asToken(limited.token) })).status).toBe(404);
		const listed = await (await call("/api/webhooks", { headers: asToken(limited.token) })).json<WebhookEndpoint[]>();
		expect(listed.map((endpoint) => endpoint.name)).toEqual(["Scoped"]);
	});

	it("rotates the secret and invalidates the old one", async () => {
		const created = await createEndpoint();
		const rotated = await send(`/api/webhooks/${created.endpoint.id}/rotate-secret`, {}).then((r) => r.json<{ secret: string }>());
		expect(rotated.secret).not.toBe(created.secret);
		expect(await getRegistry(env).getWebhookSecret(created.endpoint.id)).toBe(rotated.secret);

		const ts = 1_700_000_000;
		const oldSignature = await webhookSignature(created.secret, ts, "{}");
		const newSignature = await webhookSignature(rotated.secret, ts, "{}");
		expect(oldSignature).not.toBe(newSignature);
	});
});

describe("fan-out and delivery", () => {
	it("delivers a received event, signed, and the body carries no message body", async () => {
		const mailbox = await makeMailbox();
		const created = await createEndpoint({ mailboxIds: [mailbox.id] });
		const calls: { url: string; init: RequestInit }[] = [];
		webhookTransport.send = async (url, init) => {
			calls.push({ url, init });
			return new Response("ok", { status: 200 });
		};

		await deliverMail(mailbox, { subject: "Webhook test" });
		await getMailbox(env, mailbox.id).flushWebhookEvents();

		const pending = await getRegistry(env).listWebhookDeliveries(created.endpoint.id);
		expect(pending).toHaveLength(1);
		expect(pending[0]).toMatchObject({ type: "message.received", status: "pending", attempts: 0 });

		const result = await getRegistry(env).attemptDelivery(pending[0]!.id, pending[0]!.nextAttemptAt!);
		expect(result).toMatchObject({ ok: true, status: 200, final: true });

		expect(calls).toHaveLength(1);
		expect(calls[0]!.url).toBe("https://hooks.example.test/mail");
		expect(calls[0]!.init).toMatchObject({ method: "POST", redirect: "manual" });

		const headers = new Headers(calls[0]!.init.headers);
		expect(headers.get("x-mailbox-event")).toBe("message.received");
		expect(headers.get("x-mailbox-delivery")).toBe(pending[0]!.id);
		expect(headers.get("x-mailbox-attempt")).toBe("1");
		const timestamp = Number(headers.get("x-mailbox-timestamp"));
		expect(Number.isFinite(timestamp)).toBe(true);

		const rawBody = String(calls[0]!.init.body);
		expect(headers.get("x-mailbox-signature")).toBe(`v1=${await webhookSignature(created.secret, timestamp, rawBody)}`);
		// A short snippet is allowed; the message body itself is not.
		expect(rawBody).not.toContain("TAIL_MARKER_NOT_IN_SNIPPET");
		expect(rawBody.length).toBeLessThan(2000);

		const event = JSON.parse(rawBody) as WebhookEvent;
		expect(event).toMatchObject({ type: "message.received", mailbox: mailbox.id });
		expect(event.data).toMatchObject({
			from: "alice@sender.test",
			from_name: "Alice",
			subject: "Webhook test",
			folder: "inbox",
			spam: false,
			has_attachments: false,
			to: [mailbox.address],
		});
		expect(event.data.labels).toEqual(expect.arrayContaining(["INBOX", "UNREAD"]));
		expect(event.data.thread_id).toBeTruthy();
		expect(event.data.id).toBeTruthy();

		const after = await getRegistry(env).getWebhookDelivery(pending[0]!.id);
		expect(after).toMatchObject({ status: "success", responseStatus: 200, attempts: 1, nextAttemptAt: null });
	});

	it("retries after 1m, 5m, 30m, 2h and 6h, then fails", async () => {
		const mailbox = await makeMailbox();
		const created = await createEndpoint({ mailboxIds: [mailbox.id] });
		webhookTransport.send = async () => new Response("nope", { status: 500 });

		await deliverMail(mailbox);
		await getMailbox(env, mailbox.id).flushWebhookEvents();
		const delivery = (await getRegistry(env).listWebhookDeliveries(created.endpoint.id))[0]!;

		const delays: number[] = [];
		let at = delivery.nextAttemptAt!;
		for (let attempt = 1; attempt <= 6; attempt++) {
			const result = await getRegistry(env).attemptDelivery(delivery.id, at);
			expect(result).toMatchObject({ ok: false, status: 500, attempts: attempt });
			if (attempt < 6) {
				expect(result!.final).toBe(false);
				delays.push(result!.nextAttemptAt! - at);
				at = result!.nextAttemptAt!;
			} else {
				expect(result!.final).toBe(true);
				expect(result!.nextAttemptAt).toBeNull();
			}
		}
		expect(delays).toEqual([...WEBHOOK_RETRY_DELAYS_MS]);

		expect(await getRegistry(env).getWebhookDelivery(delivery.id)).toMatchObject({
			status: "failed",
			attempts: 6,
			nextAttemptAt: null,
			responseStatus: 500,
			error: "HTTP 500",
		});
	});

	it("treats a thrown request as a failed attempt", async () => {
		const mailbox = await makeMailbox();
		const created = await createEndpoint({ mailboxIds: [mailbox.id] });
		webhookTransport.send = async () => {
			throw new Error("connection refused");
		};
		await deliverMail(mailbox);
		await getMailbox(env, mailbox.id).flushWebhookEvents();
		const delivery = (await getRegistry(env).listWebhookDeliveries(created.endpoint.id))[0]!;
		const result = await getRegistry(env).attemptDelivery(delivery.id, delivery.nextAttemptAt!);
		expect(result).toMatchObject({ ok: false, status: null, error: "connection refused", attempts: 1 });
	});

	it("re-checks the URL guard before every send", async () => {
		const mailbox = await makeMailbox();
		const created = await createEndpoint({ mailboxIds: [mailbox.id] });
		let calls = 0;
		webhookTransport.send = async () => {
			calls++;
			return new Response("", { status: 200 });
		};
		await deliverMail(mailbox);
		await getMailbox(env, mailbox.id).flushWebhookEvents();
		const delivery = (await getRegistry(env).listWebhookDeliveries(created.endpoint.id))[0]!;

		// A stored endpoint edited behind the API's back must not be dialled either.
		await runInDurableObject(getRegistry(env), (_instance, state) => {
			state.storage.sql.exec("UPDATE webhook_endpoints SET url = ? WHERE id = ?", "https://127.0.0.1/hook", created.endpoint.id);
		});
		const result = await getRegistry(env).attemptDelivery(delivery.id, delivery.nextAttemptAt!);
		expect(result).toMatchObject({ ok: false, status: null });
		expect(result!.error).toContain("IP address");
		expect(calls).toBe(0);
	});

	it("filters by event type and mailbox scope, and skips disabled endpoints", async () => {
		const first = await makeMailbox();
		const second = await makeMailbox();
		const receivedHere = await createEndpoint({ name: "Received here", events: ["message.received"], mailboxIds: [first.id] });
		const bounced = await createEndpoint({ name: "Bounces only", events: ["message.bounced"], mailboxIds: [] });
		const disabled = await createEndpoint({ name: "Off", events: ["message.received"], mailboxIds: [first.id] });
		expect((await send(`/api/webhooks/${disabled.endpoint.id}`, { enabled: false }, "PATCH")).status).toBe(200);
		webhookTransport.send = async () => new Response("", { status: 200 });

		await deliverMail(first);
		await getMailbox(env, first.id).flushWebhookEvents();
		await deliverMail(second);
		await getMailbox(env, second.id).flushWebhookEvents();

		const registry = getRegistry(env);
		expect(await registry.listWebhookDeliveries(receivedHere.endpoint.id)).toHaveLength(1);
		expect(await registry.listWebhookDeliveries(bounced.endpoint.id)).toHaveLength(0);
		expect(await registry.listWebhookDeliveries(disabled.endpoint.id)).toHaveLength(0);
	});

	it("re-checks the token person's role when subscribing and when delivering", async () => {
		const mine = await makeMailbox();
		const other = await makeMailbox();
		const person = `member-${crypto.randomUUID().slice(0, 8)}@example.test`;
		await getRegistry(env).setMember(mine.id, person, "member");
		const tokenRes = await send("/api/tokens", { name: "Ops token", email: person, scopes: ["webhooks:manage"] });
		expect(tokenRes.status).toBe(201);
		const token = (await tokenRes.json<CreateApiTokenResponse>()).token;
		const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
		const body = (ids: string[]) =>
			JSON.stringify({
				name: "Ops hook",
				url: "https://hooks.example.test/ops",
				events: ["message.received"],
				mailboxIds: ids,
			});

		// A mailbox the person has no role in is not confirmed, even to a token.
		expect((await call("/api/webhooks", { method: "POST", headers: auth, body: body([other.id]) })).status).toBe(404);
		const created = await call("/api/webhooks", { method: "POST", headers: auth, body: body([mine.id]) });
		expect(created.status).toBe(201);
		const id = (await created.json<CreateWebhookResponse>()).endpoint.id;

		// Losing the mailbox disables the endpoint, and delivery checks the role again.
		await getRegistry(env).removeMember(mine.id, person);
		expect((await getRegistry(env).getWebhookEndpoint(id))?.enabled).toBe(false);
		await deliverMail(mine);
		await getMailbox(env, mine.id).flushWebhookEvents();
		expect(await getRegistry(env).listWebhookDeliveries(id)).toHaveLength(0);
	});

	it("sends an endpoint's test event and logs it", async () => {
		const created = await createEndpoint();
		webhookTransport.send = async () => new Response(null, { status: 204 });
		const result = await send(`/api/webhooks/${created.endpoint.id}/test`, {}).then((r) => r.json<WebhookTestResult>());
		expect(result).toMatchObject({ ok: true, status: 204, error: null });
		const deliveries = await get<WebhookDelivery[]>(`/api/webhooks/${created.endpoint.id}/deliveries`);
		expect(deliveries[0]).toMatchObject({ id: result.deliveryId, status: "success", attempts: 1 });
	});
});

describe("failure streaks", () => {
	it("disables only after 20 failures spread over 12 hours", () => {
		const now = 1_700_000_000_000;
		expect(nextFailureState({ consecutiveFailures: 19, failingSince: now - 13 * 3_600_000, disabledAt: null }, now)).toMatchObject({
			consecutiveFailures: 20,
			disable: true,
		});
		expect(nextFailureState({ consecutiveFailures: 19, failingSince: now - 3_600_000, disabledAt: null }, now)).toMatchObject({
			consecutiveFailures: 20,
			disable: false,
		});
		expect(nextFailureState({ consecutiveFailures: 0, failingSince: null, disabledAt: null }, now)).toMatchObject({
			consecutiveFailures: 1,
			failingSince: now,
			disable: false,
		});
	});

	it("turns an endpoint off when the streak crosses the line", async () => {
		const mailbox = await makeMailbox();
		const created = await createEndpoint({ mailboxIds: [mailbox.id] });
		webhookTransport.send = async () => new Response("no", { status: 503 });
		await deliverMail(mailbox);
		await getMailbox(env, mailbox.id).flushWebhookEvents();
		const delivery = (await getRegistry(env).listWebhookDeliveries(created.endpoint.id))[0]!;

		// Pretend 19 attempts have already failed over the last 13 hours.
		await runInDurableObject(getRegistry(env), (_instance, state) => {
			state.storage.sql.exec(
				"UPDATE webhook_endpoints SET consecutive_failures = 19, failing_since = ? WHERE id = ?",
				Date.now() - 13 * 3_600_000,
				created.endpoint.id,
			);
		});

		const result = await getRegistry(env).attemptDelivery(delivery.id, delivery.nextAttemptAt!);
		expect(result).toMatchObject({ ok: false, final: true, endpointDisabled: true, nextAttemptAt: null });

		const endpoint = await getRegistry(env).getWebhookEndpoint(created.endpoint.id);
		expect(endpoint).toMatchObject({ enabled: false, consecutiveFailures: 20 });
		expect(endpoint!.disabledAt).not.toBeNull();
	});

	it("resets the streak on a success", async () => {
		const mailbox = await makeMailbox();
		const created = await createEndpoint({ mailboxIds: [mailbox.id] });
		await deliverMail(mailbox);
		await getMailbox(env, mailbox.id).flushWebhookEvents();
		const delivery = (await getRegistry(env).listWebhookDeliveries(created.endpoint.id))[0]!;

		webhookTransport.send = async () => new Response("", { status: 500 });
		await getRegistry(env).attemptDelivery(delivery.id, delivery.nextAttemptAt!);
		expect((await getRegistry(env).getWebhookEndpoint(created.endpoint.id))!.consecutiveFailures).toBe(1);

		const retried = await getRegistry(env).retryWebhookDelivery(delivery.id);
		expect(retried).toMatchObject({ ok: false, attempts: 1 });
		webhookTransport.send = async () => new Response("", { status: 200 });
		await getRegistry(env).retryWebhookDelivery(delivery.id);
		expect(await getRegistry(env).getWebhookEndpoint(created.endpoint.id)).toMatchObject({
			consecutiveFailures: 0,
			failingSince: null,
		});
	});
});

describe("the outbox cursor", () => {
	it("arms the alarm so the outbox is pruned after a day", async () => {
		const mailbox = await makeMailbox();
		await deliverMail(mailbox);
		const alarm = await runInDurableObject(getMailbox(env, mailbox.id), (_instance, state) => state.storage.getAlarm());
		expect(alarm).not.toBeNull();
		expect(alarm!).toBeGreaterThan(Date.now() + OUTBOX_RETENTION_MS - 60_000);
	});

	it("only advances after the directory accepts the batch, and never duplicates", async () => {
		const mailbox = await makeMailbox();
		const created = await createEndpoint({ mailboxIds: [mailbox.id] });
		webhookTransport.send = async () => new Response("", { status: 200 });
		const restore = breakEnqueue();
		try {
			await deliverMail(mailbox);
			// The automatic fan-out has failed by now; a manual run reports failure too.
			const failed = await getMailbox(env, mailbox.id).flushWebhookEvents();
			expect(failed.ok).toBe(false);
			expect(await getRegistry(env).listWebhookDeliveries(created.endpoint.id)).toHaveLength(0);
		} finally {
			restore();
		}

		const flushed = await getMailbox(env, mailbox.id).flushWebhookEvents();
		expect(flushed).toMatchObject({ ok: true, sent: 1 });
		expect(await getRegistry(env).listWebhookDeliveries(created.endpoint.id)).toHaveLength(1);

		const again = await getMailbox(env, mailbox.id).flushWebhookEvents();
		expect(again).toMatchObject({ ok: true, sent: 0 });
		expect(await getRegistry(env).listWebhookDeliveries(created.endpoint.id)).toHaveLength(1);
	});
});

describe("what does not emit", () => {
	it("emits nothing for drafts, soft bounces, imported mail or blocked senders", async () => {
		const mailbox = await makeMailbox();
		const api = `/api/mailboxes/${mailbox.id}`;
		await send(`${api}/settings`, { undoSendSeconds: 0 }, "PATCH");

		const draft = await send(`${api}/drafts`, {
			to: [{ name: "Bob", address: "bob@else.test" }],
			subject: "A draft",
			html: "<p>Hi</p>",
		}).then((response) => response.json<DraftDetail>());
		expect(await eventsOf(mailbox)).toHaveLength(0);

		failSend = { code: "E_RATE_LIMIT_EXCEEDED", message: "slow down" };
		expect((await send(`${api}/drafts/${draft.id}/send`, {})).status).toBe(503);
		failSend = null;
		// The ledger has queued + soft_bounced rows, but neither becomes a webhook.
		const delivery = await get<{ events: { type: string }[] }>(`${api}/messages/${draft.id}/delivery`);
		expect(delivery.events.map((event) => event.type)).toEqual(["queued", "soft_bounced"]);
		expect(await eventsOf(mailbox)).toHaveLength(0);
	});

	it("skips imported mail even when it goes through ingest", async () => {
		const mailbox = await makeMailbox();
		const now = Date.now();
		const input: IngestInput = {
			id: crypto.randomUUID(),
			messageId: "imported@else.test",
			inReplyTo: null,
			references: [],
			from: { name: "Old", address: "old@else.test" },
			to: [{ name: "Me", address: mailbox.address }],
			cc: [],
			bcc: [],
			replyTo: [],
			subject: "Imported",
			sentAt: now,
			receivedAt: now,
			text: "Old mail",
			html: null,
			htmlKey: null,
			rawKey: null,
			size: 8,
			authResults: null,
			attachments: [],
			labelIds: ["INBOX", "UNREAD"],
			imported: true,
		};
		expect((await getMailbox(env, mailbox.id).ingest(input)).status).toBe("stored");
		expect(await eventsOf(mailbox)).toHaveLength(0);
	});

	it("announces Spam as spam, but never mail from a blocked sender", async () => {
		const mailbox = await makeMailbox();
		await deliverMail(mailbox, {
			subject: "Failed authentication",
			extraHeaders: ["Authentication-Results: mx.cloudflare.net; spf=fail; dkim=none; dmarc=fail"],
		});
		const events = await eventsOf(mailbox);
		expect(events).toHaveLength(1);
		const event = JSON.parse(events[0]!.payload) as WebhookEvent;
		expect(event.data).toMatchObject({ spam: true, folder: "spam" });
		expect(event.data.labels).toContain("SPAM");

		const blocked = await makeMailbox();
		expect((await send(`/api/mailboxes/${blocked.id}/blocked-senders`, { value: "alice@sender.test" })).status).toBe(201);
		await deliverMail(blocked);
		expect(await eventsOf(blocked)).toHaveLength(0);
	});
});
