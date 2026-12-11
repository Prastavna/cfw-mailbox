import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DraftDetail, Me, SendResult, ThreadDetail, ThreadPage, Mailbox } from "../shared/api";
import { addressInDomains } from "../shared/address";
import { getRegistry } from "../workers/registry/RegistryDO";
import type { ExtensionInfo, TrackingSettings } from "../shared/extensions";
import { transport, withTrackedLinks, withTrackingPixel } from "../workers/email/outbound";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { MAILBOX_MIGRATIONS } from "../workers/mailbox/schema";
import { runMigrations } from "../workers/lib/migrate";
import { handleTracking } from "../extensions/tracking/route";
import { isTrackingReady, signTrackingToken, verifyTrackingToken } from "../extensions/tracking/pixel";
import { makeMailbox } from "./helpers";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();
const trackingSettings = (body: unknown) => send("/api/extensions/tracking", body, "PUT").then((r) => r.json<TrackingSettings>());

describe("tracked link rewriting", () => {
	it("wraps anchors, leaves lookalikes alone and stays linear on a hostile body", async () => {
		const wrapped = await withTrackedLinks(
			`<p><abbr>HTML</abbr> <a class="x" href="https://example.test/a?b=1&amp;c=2">link</a></p>`,
			async (url) => `https://track.test/c?u=${encodeURIComponent(url)}`,
		);
		expect(wrapped).toContain("https://track.test/c?u=" + encodeURIComponent("https://example.test/a?b=1&c=2"));
		expect(wrapped).toContain("<abbr>HTML</abbr>");

		// 300,000 characters of `<a` with no closing `>` used to cost one scan of
		// the tail per fragment; the linear scan must finish promptly and change nothing.
		const hostile = "<a".repeat(150_000);
		const started = performance.now();
		expect(await withTrackedLinks(hostile, async () => "https://track.test/x")).toBe(hostile);
		expect(performance.now() - started).toBeLessThan(2000);
	});
});

let outbox: EmailMessageBuilder[] = [];
let failWith: { code: string; message: string } | null = null;
const realSend = transport.send;

beforeEach(async () => {
	outbox = [];
	failWith = null;
	transport.send = async (_env, message) => {
		if (failWith) throw Object.assign(new Error(failWith.message), { code: failWith.code });
		outbox.push(message);
		return { messageId: `<tracked-${outbox.length}@cfw.test>` };
	};
	// Open Tracking settings belong to the single test user.
	await trackingSettings({ enabled: false, trackByDefault: false });
});
afterEach(() => {
	transport.send = realSend;
});

async function setup(undoSendSeconds = 0) {
	const mb = await makeMailbox();
	const api = `/api/mailboxes/${mb.id}`;
	expect((await send(`${api}/settings`, { undoSendSeconds }, "PATCH")).status).toBe(200);
	const createDraft = async (body: object) => {
		const res = await send(`${api}/drafts`, body);
		expect(res.status).toBe(201);
		return res.json<DraftDetail>();
	};
	const list = async (label: string) => (await get<ThreadPage>(`${api}/threads?label=${label}`)).threads;
	const detail = async (threadId: string) => get<ThreadDetail>(`${api}/threads/${threadId}`);
	return { mb, api, createDraft, list, detail };
}

function pixelUrl(html: string): string {
	const match = /(https?:\/\/[^"']+\/t\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.[A-Za-z0-9_-]{22}\.gif)/.exec(html);
	if (!match) throw new Error(`No pixel in ${html}`);
	return match[1]!;
}

/** Calls the public route with a context that lets us await recordOpen(). */
async function hit(url: string, method = "GET") {
	let pending: Promise<unknown> = Promise.resolve();
	const ctx = { waitUntil: (p: Promise<unknown>) => (pending = p), passThroughOnException: () => {} } as unknown as ExecutionContext;
	const res = await handleTracking(new Request(url, { method }), env, ctx);
	await pending;
	return res;
}

const openRows = (mb: Mailbox) =>
	runInDurableObject(getMailbox(env, mb.id), (_i, state) =>
		state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM message_opens").one().n,
	);

describe("tokens and the pixel image", () => {
	it("requires a long enough secret", () => {
		expect(isTrackingReady({})).toBe(false);
		expect(isTrackingReady({ TRACKING_SECRET: "too-short" })).toBe(false);
		expect(isTrackingReady({ TRACKING_SECRET: "x".repeat(32) })).toBe(true);
	});

	it("signs and verifies one mailbox/message pair", async () => {
		const secret = "x".repeat(32);
		const token = await signTrackingToken(secret, "mailbox-a", "message-a");
		expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
		expect(await verifyTrackingToken(secret, "mailbox-a", "message-a", token)).toBe(true);
		expect(await verifyTrackingToken(secret, "mailbox-b", "message-a", token)).toBe(false);
		expect(await verifyTrackingToken(secret, "mailbox-a", "message-b", token)).toBe(false);
		expect(await verifyTrackingToken(secret, "mailbox-a", "message-a", `${token.slice(0, -1)}A`)).toBe(false);
	});

	it("inserts the image at the top of a fragment or just inside <body>", () => {
		const url = "https://mail.example/t/x/y.gif";
		expect(withTrackingPixel("<p>Hi</p>", url)).toBe(
			`<img src="${url}" width="1" height="1" alt="" style="display:block;border:0" /><p>Hi</p>`,
		);
		expect(withTrackingPixel("<!doctype html><html><body><p>Hi</p></body></html>", url)).toBe(
			`<!doctype html><html><body><img src="${url}" width="1" height="1" alt="" style="display:block;border:0" /><p>Hi</p></body></html>`,
		);
	});
});

describe("settings", () => {
	it("are off by default, can be enabled, and appear in the launcher", async () => {
		const initial = await get<TrackingSettings>("/api/extensions/tracking");
		expect(initial).toEqual({ enabled: false, trackByDefault: false, ready: true });

		const saved = await trackingSettings({ enabled: true, trackByDefault: true });
		expect(saved).toEqual({ enabled: true, trackByDefault: true, ready: true });

		const loaded = await get<TrackingSettings>("/api/extensions/tracking");
		expect(loaded).toMatchObject({ enabled: true, trackByDefault: true });

		const list = await get<ExtensionInfo[]>("/api/extensions");
		expect(list.find((e) => e.id === "tracking")).toMatchObject({ enabled: true, ready: true });
	});
});

describe("domain defaults", () => {
	it("matches the apex and its subdomains, not a lookalike", () => {
		expect(addressInDomains("me@school.example", "school.example")).toBe(true);
		expect(addressInDomains("me@mail.school.example", "school.example")).toBe(true);
		expect(addressInDomains("me@notschool.example", "school.example")).toBe(false);
		expect(addressInDomains("me@example.test", "")).toBe(false);
	});

	it("starts new drafts tracked for a configured domain, unless the sender turns it off", async () => {
		const registry = getRegistry(env);
		await registry.addDomain("school.example");
		const created = await registry.createMailbox({
			address: `me-${crypto.randomUUID().slice(0, 8)}@school.example`,
			displayName: "Me",
		});
		expect(created.ok).toBe(true);
		if (!created.ok) return;

		const api = `/api/mailboxes/${created.value.id}`;
		const draft = (body: object) => send(`${api}/drafts`, body).then((r) => r.json<DraftDetail>());
		const fields = { to: [{ name: "Bob", address: "bob@else.test" }], subject: "Hello", html: "<p>Hello</p>" };

		expect((await draft(fields)).trackOpens).toBe(true);
		expect((await draft({ ...fields, trackOpens: false })).trackOpens).toBe(false);

		const me = await get<Me>("/api/me");
		expect(me.mailboxes.find((m) => m.id === created.value.id)?.trackingByDefault).toBe(true);
	});

	it("leaves other domains off by default", async () => {
		const { createDraft } = await setup();
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Hello", html: "<p>Hello</p>" });
		expect(draft.trackOpens).toBe(false);
	});
});

describe("sending with tracking", () => {
	it("adds exactly one pixel and records opens against the sent message", async () => {
		const { mb, api, createDraft, list, detail } = await setup();
		await trackingSettings({ enabled: true, trackByDefault: false });
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Tracked", html: "<p>Hello</p>", trackOpens: true });
		expect(draft.trackOpens).toBe(true);

		const res = await send(`${api}/drafts/${draft.id}/send`, {});
		expect(res.status).toBe(200);
		expect(await res.json<SendResult>()).toMatchObject({ status: "sent", tracking: "on" });

		expect(outbox).toHaveLength(1);
		const html = String(outbox[0]!.html);
		expect(html.match(/\/t\//g)).toHaveLength(1);
		const url = pixelUrl(html);

		const threadId = (await list("SENT"))[0]!.id;
		const thread = await detail(threadId);
		const message = thread.messages[0]!;
		expect(message.openTracking).toEqual({ opens: 0, firstOpenedAt: null, lastOpenedAt: null });
		// The stored copy (and therefore thread view and export) has no pixel.
		expect(message.html ?? "").not.toContain("/t/");

		const pixel = await hit(url);
		expect(pixel.status).toBe(200);
		expect(pixel.headers.get("content-type")).toBe("image/gif");
		expect(pixel.headers.get("cache-control")).toContain("no-store");
		expect(pixel.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
		expect((await pixel.arrayBuffer()).byteLength).toBe(43);

		const after = (await detail(threadId)).messages[0]!;
		expect(after.openTracking).toMatchObject({ opens: 1 });
		expect(after.openTracking!.firstOpenedAt).toEqual(expect.any(Number));
		expect(after.openTracking!.lastOpenedAt).toEqual(expect.any(Number));
		expect(await openRows(mb)).toBe(1);
	});

	it("sends untracked when the extension is off, and says so", async () => {
		const { api, createDraft, list } = await setup();
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "No tracking", html: "<p>Hello</p>", trackOpens: true });
		const result = await send(`${api}/drafts/${draft.id}/send`, {}).then((r) => r.json<SendResult>());
		expect(result.tracking).toBe("off");
		expect(String(outbox[0]!.html)).not.toContain("/t/");
		const threadId = (await list("SENT"))[0]!.id;
		expect((await get<ThreadDetail>(`${api}/threads/${threadId}`)).messages[0]!.openTracking).toBeNull();
	});

	it("refuses tracking for an HTML-less draft", async () => {
		const { api, createDraft, list } = await setup();
		await trackingSettings({ enabled: true, trackByDefault: false });
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Text only", html: "", trackOpens: true });
		const res = await send(`${api}/drafts/${draft.id}/send`, {});
		expect(res.status).toBe(400);
		expect(outbox).toHaveLength(0);
		expect((await list("DRAFT")).map((t) => t.subject)).toEqual(["Text only"]);
	});

	it("keeps the preference through cancel-send, and can be turned off before resending", async () => {
		const { api, createDraft } = await setup(10);
		await trackingSettings({ enabled: true, trackByDefault: false });
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Queued", html: "<p>Hello</p>", trackOpens: true });
		expect((await send(`${api}/drafts/${draft.id}/send`, {})).status).toBe(200);

		const queued = await get<DraftDetail>(`${api}/drafts/${draft.id}`);
		expect(queued.trackOpens).toBe(true);

		await send(`${api}/drafts/${draft.id}/cancel-send`, {});
		const cancelled = await get<DraftDetail>(`${api}/drafts/${draft.id}`);
		expect(cancelled.trackOpens).toBe(true);

		// Turn tracking off, then send at once so there is no second undo window.
		await send(`${api}/settings`, { undoSendSeconds: 0 }, "PATCH");
		await send(
			`${api}/drafts/${draft.id}`,
			{ to: cancelled.to, cc: cancelled.cc, bcc: cancelled.bcc, subject: cancelled.subject, html: cancelled.html, trackOpens: false },
			"PUT",
		);
		const result = await send(`${api}/drafts/${draft.id}/send`, {}).then((r) => r.json<SendResult>());
		expect(result.tracking).toBe("off");
		expect(String(outbox[0]!.html)).not.toContain("/t/");
	});

	it("clears the queued tracking origin after a permanent failure but keeps the preference", async () => {
		const { api, createDraft } = await setup();
		await trackingSettings({ enabled: true, trackByDefault: false });
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Nope", html: "<p>Hello</p>", trackOpens: true });
		failWith = { code: "E_VALIDATION_ERROR", message: "Not allowed" };
		expect((await send(`${api}/drafts/${draft.id}/send`, {})).status).toBe(422);
		failWith = null;

		const back = await get<DraftDetail>(`${api}/drafts/${draft.id}`);
		expect(back.trackOpens).toBe(true);
		expect(back.sendError).toContain("Not allowed");
		const threadId = back.threadId;
		expect((await get<ThreadDetail>(`${api}/threads/${threadId}`)).messages[0]!.openTracking).toBeNull();

		// The preference survived: a successful retry tracks again.
		const result = await send(`${api}/drafts/${draft.id}/send`, {}).then((r) => r.json<SendResult>());
		expect(result.tracking).toBe("on");
		expect(String(outbox[0]!.html)).toContain("/t/");
	});
});

describe("the public pixel", () => {
	async function trackedMessage() {
		const { mb, api, createDraft, list, detail } = await setup();
		await trackingSettings({ enabled: true, trackByDefault: false });
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Open me", html: "<p>Hello</p>", trackOpens: true });
		await send(`${api}/drafts/${draft.id}/send`, {});
		const threadId = (await list("SENT"))[0]!.id;
		return { mb, api, threadId, detail, url: pixelUrl(String(outbox[0]!.html)) };
	}

	it("debounces repeat fetches, then counts again after a minute", async () => {
		const { mb, detail, threadId, url } = await trackedMessage();
		await hit(url);
		await hit(url);
		expect((await detail(threadId)).messages[0]!.openTracking!.opens).toBe(1);

		await runInDurableObject(getMailbox(env, mb.id), (_i, state) =>
			state.storage.sql.exec("UPDATE message_opens SET last_opened_at = last_opened_at - 61000"),
		);
		await hit(url);
		expect((await detail(threadId)).messages[0]!.openTracking!.opens).toBe(2);
		expect(await openRows(mb)).toBe(1);
	});

	it("returns the image for HEAD without recording", async () => {
		const { mb, url } = await trackedMessage();
		const res = await hit(url, "HEAD");
		expect(res.status).toBe(200);
		expect(res.headers.get("content-length")).toBe("43");
		expect((await res.arrayBuffer()).byteLength).toBe(0);
		expect(await openRows(mb)).toBe(0);
	});

	it("returns the same image for an invalid token and records nothing", async () => {
		const { mb, url } = await trackedMessage();
		const bad = url.replace(/\.gif$/, "x.gif");
		const res = await hit(bad);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("image/gif");
		expect(await openRows(mb)).toBe(0);
	});

	it("ignores a draft, even if its preference is on", async () => {
		const { mb, api, createDraft } = await setup();
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Draft", html: "<p>Hello</p>", trackOpens: true });
		await getMailbox(env, mb.id).recordOpen(draft.id);
		expect(await openRows(mb)).toBe(0);
		expect((await get<DraftDetail>(`${api}/drafts/${draft.id}`)).trackOpens).toBe(true);
	});

	it("removes the open row when the message is deleted", async () => {
		const { mb, api, threadId, url } = await trackedMessage();
		await hit(url);
		expect(await openRows(mb)).toBe(1);

		expect((await send(`${api}/threads/modify`, { threadIds: [threadId], addLabelIds: ["TRASH"], removeLabelIds: [] })).status).toBe(200);
		expect((await send(`${api}/threads/delete`, { threadIds: [threadId] })).status).toBe(200);
		expect(await openRows(mb)).toBe(0);
	});
});

describe("migration", () => {
	it("applies the current schema to a database that looks like v9", async () => {
		const mb = await makeMailbox();
		const stub = getMailbox(env, mb.id);
		await runInDurableObject(stub, (_i, state) => {
			const sql = state.storage.sql;
			sql.exec("DROP TRIGGER message_opens_cleanup");
			sql.exec("DROP TABLE message_opens");
			sql.exec("ALTER TABLE messages DROP COLUMN tracking_origin");
			sql.exec("ALTER TABLE messages DROP COLUMN track_opens");
			sql.exec("ALTER TABLE messages DROP COLUMN queued_by");
			// v13 added approvals; a v9 database doesn't have it yet.
			sql.exec("DROP TABLE approvals");
			// v14 added the delivery ledger.
			sql.exec("DROP TRIGGER delivery_events_cleanup");
			sql.exec("DROP TABLE delivery_events");
			sql.exec("ALTER TABLE messages DROP COLUMN delivery_status");
			// v15 added the webhook outbox.
			sql.exec("DROP TABLE outbox_events");
			sql.exec("ALTER TABLE messages DROP COLUMN delivered_to");
			// v17 added the Screener (and its system label).
			sql.exec("DROP TABLE screener_senders");
			sql.exec("DELETE FROM labels WHERE id = 'SCREENER'");
			// v18 added imports.
			sql.exec("DROP TABLE imports");
			// v20 added the idempotency key store and v21 draft versions.
			sql.exec("DROP TABLE idempotency_keys");
			sql.exec("ALTER TABLE messages DROP COLUMN version");
			// v22 added the restore columns to `imports`, which is dropped above with
			// the v18 table, and v23 team triage.
			sql.exec("DROP TABLE thread_notes");
			sql.exec("DROP INDEX IF EXISTS idx_threads_assigned");
			sql.exec("ALTER TABLE threads DROP COLUMN assigned_to");
			sql.exec("ALTER TABLE threads DROP COLUMN assigned_at");
			sql.exec("ALTER TABLE threads DROP COLUMN assigned_by");
			// v25 added contact groups.
			sql.exec("DROP TABLE contact_group_members");
			sql.exec("DROP TABLE contact_groups");
			// v26 added mail merge.
			sql.exec("DROP TABLE mail_merge_recipients");
			sql.exec("DROP TABLE mail_merges");
			// v27 added filter enabled/position and v29 its author.
			sql.exec("ALTER TABLE filters DROP COLUMN enabled");
			sql.exec("ALTER TABLE filters DROP COLUMN position");
			sql.exec("ALTER TABLE filters DROP COLUMN created_by");
			// v19 added analytics indexes on tables that already existed.
			for (const index of ["idx_messages_sent_at", "idx_messages_received_at", "idx_messages_from", "idx_delivery_events_type"]) {
				sql.exec(`DROP INDEX IF EXISTS ${index}`);
			}
			// v30 added message content hashes and the delivery-event age index.
			sql.exec("DROP INDEX IF EXISTS idx_events_occurred");
			sql.exec("DROP INDEX IF EXISTS idx_messages_message_hash");
			sql.exec("ALTER TABLE messages DROP COLUMN content_hash");
			// v31 added per-user writing identities.
			sql.exec("DROP TABLE IF EXISTS user_identity");
			// v33 added the Screener origin marker.
			sql.exec("DROP INDEX IF EXISTS idx_messages_thread_screened");
			sql.exec("ALTER TABLE messages DROP COLUMN screened_at");
			sql.exec("DELETE FROM _migrations WHERE version >= 10");
			runMigrations(state.storage, MAILBOX_MIGRATIONS);

			const columns = sql
				.exec<{ name: string }>("PRAGMA table_info(messages)")
				.toArray()
				.map((r) => r.name);
			expect(columns).toContain("track_opens");
			expect(columns).toContain("tracking_origin");
			expect(columns).toContain("queued_by");
			expect(columns).toContain("delivery_status");
			expect(columns).toContain("delivered_to");
			expect(columns).toContain("version");
			expect(sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'message_opens'").toArray()).toHaveLength(1);
			expect(sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'approvals'").toArray()).toHaveLength(1);
			expect(sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'delivery_events'").toArray()).toHaveLength(1);
			expect(sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'outbox_events'").toArray()).toHaveLength(1);
			expect(sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'screener_senders'").toArray()).toHaveLength(1);
			expect(sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'imports'").toArray()).toHaveLength(1);
			expect(sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'idempotency_keys'").toArray()).toHaveLength(1);
			expect(sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'thread_notes'").toArray()).toHaveLength(1);
			expect(sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'contact_groups'").toArray()).toHaveLength(1);
			expect(sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'mail_merges'").toArray()).toHaveLength(1);
			const threadColumns = sql
				.exec<{ name: string }>("PRAGMA table_info(threads)")
				.toArray()
				.map((r) => r.name);
			expect(threadColumns).toContain("assigned_to");
			expect(sql.exec("SELECT id FROM labels WHERE id = 'SCREENER'").toArray()).toHaveLength(1);
			expect(sql.exec("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'message_opens_cleanup'").toArray()).toHaveLength(1);
			expect(sql.exec("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'delivery_events_cleanup'").toArray()).toHaveLength(1);
			expect(sql.exec("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'attachments_fts_insert'").toArray()).toHaveLength(0);
		});
	});
});
