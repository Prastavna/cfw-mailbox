import { env, exports } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DraftDetail, Mailbox, MessageDelivery, SendResult, ThreadDetail, ThreadPage } from "../shared/api";
import type { TrackingSettings } from "../shared/extensions";
import { transport } from "../workers/email/outbound";
import { handleInbound } from "../workers/email/inbound";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { clickTrackingUrl, signClickToken, verifyClickToken } from "../extensions/tracking/click";
import { handleClick, handleTracking } from "../extensions/tracking/route";
import { eml, inbound, makeMailbox } from "./helpers";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();
const trackingSettings = (body: unknown) => send("/api/extensions/tracking", body, "PUT").then((r) => r.json<TrackingSettings>());

type Route = (request: Request, env: Env, ctx: ExecutionContext) => Promise<Response>;

let outbox: EmailMessageBuilder[] = [];
let failWith: { code: string; message: string } | null = null;
const realSend = transport.send;

beforeEach(async () => {
	outbox = [];
	failWith = null;
	transport.send = async (_env, message) => {
		if (failWith) throw Object.assign(new Error(failWith.message), { code: failWith.code });
		outbox.push(message);
		return { messageId: `<sent-${outbox.length}@cfw.test>` };
	};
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
	const delivery = async (messageId: string) => {
		const res = await call(`${api}/messages/${messageId}/delivery`);
		return { status: res.status, body: res.ok ? ((await res.json()) as MessageDelivery) : null };
	};
	const sendDraft = async (draft: DraftDetail) => send(`${api}/drafts/${draft.id}/send`, {});
	/** The newest SENT message in a thread. */
	const sentMessage = async (threadId: string) => {
		const thread = await detail(threadId);
		return thread.messages.filter((m) => m.labelIds.includes("SENT")).at(-1)!;
	};
	return { mb, api, createDraft, list, detail, delivery, sendDraft, sentMessage };
}

/** Calls a public tracking route with a context that lets us await its background work. */
async function publicRoute(route: Route, url: string, init?: RequestInit) {
	let pending: Promise<unknown> = Promise.resolve();
	const ctx = { waitUntil: (p: Promise<unknown>) => (pending = p), passThroughOnException: () => {} } as unknown as ExecutionContext;
	const res = await route(new Request(url, init), env, ctx);
	await pending;
	return res;
}

function urlIn(html: string, prefix: "/c/" | "/t/"): string {
	const pattern = new RegExp(`https?://[^"']+${prefix === "/c/" ? "\\/c\\/" : "\\/t\\/"}[^"']+`);
	const match = pattern.exec(html);
	if (!match) throw new Error(`No ${prefix} URL in ${html}`);
	return match[0];
}

const trackedLink = (href: string) => `<p>Read <a href="${href}">the notes</a>.</p>`;

/** A minimal RFC 3464 delivery status notification. */
function dsn(options: {
	to: string;
	reportId?: string;
	originalId: string;
	status: string;
	diagnostic?: string;
	recipient?: string;
	authorDomain?: string;
	authenticated?: boolean;
}): string {
	const recipient = options.recipient ?? "bob@else.test";
	return [
		`From: Mail Delivery System <MAILER-DAEMON@${options.authorDomain ?? "else.test"}>`,
		`To: ${options.to}`,
		"Subject: Undelivered Mail Returned to Sender",
		`Date: ${new Date().toUTCString()}`,
		"MIME-Version: 1.0",
		...(options.reportId ? [`Message-ID: <${options.reportId}>`] : []),
		...(options.authenticated === false ? [] : ["Authentication-Results: mx.cloudflare.net; dmarc=pass"]),
		'Content-Type: multipart/report; report-type=delivery-status; boundary="report-1"',
		"",
		"--report-1",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"Your message could not be delivered.",
		`<${recipient}>: host else.test said: ${options.diagnostic ?? "550 5.1.1 no such user"}`,
		"",
		"--report-1",
		"Content-Type: message/delivery-status",
		"",
		"Reporting-MTA: dns; mx.example.test",
		"",
		`Final-Recipient: rfc822; ${recipient}`,
		"Action: failed",
		`Status: ${options.status}`,
		`Diagnostic-Code: smtp; ${options.diagnostic ?? "550 5.1.1 no such user"}`,
		"",
		"--report-1",
		"Content-Type: message/rfc822",
		"",
		"From: Me <me@example.test>",
		`To: ${recipient}`,
		"Subject: Hello",
		`Message-ID: <${options.originalId}>`,
		"",
		"Hi",
		"--report-1--",
		"",
	].join("\r\n");
}

async function deliver(mb: Mailbox, raw: string) {
	const { message, rejected } = inbound(raw, mb.address);
	await handleInbound(message, env);
	expect(rejected).toEqual([]);
}

describe("the delivery ledger", () => {
	it("records queued and sent, and shows the status in Sent", async () => {
		const { api, createDraft, list, delivery } = await setup(0);
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Ledger", html: "<p>Hi</p>" });
		expect((await send(`${api}/drafts/${draft.id}/send`, {})).status).toBe(200);

		const sent = await list("SENT");
		expect(sent[0]).toMatchObject({ subject: "Ledger", deliveryStatus: "sent", opened: false, clicked: false });

		const { status, body } = await delivery(draft.id);
		expect(status).toBe(200);
		expect(body!.status).toBe("sent");
		expect(body!.events.map((e) => e.type)).toEqual(["queued", "sent"]);
		expect(body!.events[1]!.metadata).toEqual({ messageId: "sent-1@cfw.test" });
	});

	it("records a permanent failure and returns the message to Drafts", async () => {
		const { api, createDraft, list, delivery } = await setup(0);
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Nope" });
		failWith = { code: "E_SENDER_NOT_VERIFIED", message: "sender not verified" };
		expect((await send(`${api}/drafts/${draft.id}/send`, {})).status).toBe(422);
		failWith = null;

		expect((await list("DRAFT")).map((t) => t.subject)).toEqual(["Nope"]);
		const { body } = await delivery(draft.id);
		expect(body!.status).toBe("failed");
		expect(body!.events.map((e) => e.type)).toEqual(["queued", "failed"]);
		expect(body!.events[1]).toMatchObject({ errorCause: "E_SENDER_NOT_VERIFIED", source: "send" });
	});

	it("marks a temporary failure as a soft bounce, then failed after the last retry", async () => {
		const { mb, api, createDraft, list, delivery } = await setup(0);
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Retry" });
		failWith = { code: "E_RATE_LIMIT_EXCEEDED", message: "slow down" };
		expect((await send(`${api}/drafts/${draft.id}/send`, {})).status).toBe(503);
		expect((await delivery(draft.id)).body!).toMatchObject({ status: "soft_bounced" });
		expect((await delivery(draft.id)).body!.events.map((e) => e.type)).toEqual(["queued", "soft_bounced"]);

		// Pretend the three retries ran: the next attempt is the last one.
		const stub = getMailbox(env, mb.id);
		await runInDurableObject(stub, (_i, state) =>
			state.storage.sql.exec("UPDATE messages SET send_attempts = 3, send_at = 0 WHERE id = ?", draft.id),
		);
		expect(await runDurableObjectAlarm(stub)).toBe(true);
		expect((await list("DRAFT")).map((t) => t.subject)).toEqual(["Retry"]);
		expect((await delivery(draft.id)).body!).toMatchObject({ status: "failed" });
		expect((await delivery(draft.id)).body!.events.at(-1)!.type).toBe("failed");
		failWith = null;
	});
});

describe("opens on the ledger", () => {
	it("writes an opened event and leaves a delivered status alone", async () => {
		const { mb, api, createDraft, list, delivery, sentMessage } = await setup(0);
		await trackingSettings({ enabled: true, trackByDefault: false });
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Open", html: "<p>Hello</p>", trackOpens: true });
		await send(`${api}/drafts/${draft.id}/send`, {});
		const threadId = (await list("SENT"))[0]!.id;
		const message = await sentMessage(threadId);
		const pixel = urlIn(String(outbox[0]!.html), "/t/");

		// A provider later confirms delivery.
		await runInDurableObject(getMailbox(env, mb.id), (_i, state) => {
			state.storage.sql.exec(
				`INSERT INTO delivery_events (id, email_id, type, source, occurred_at) VALUES (?, ?, 'delivered', 'provider', ?)`,
				crypto.randomUUID(),
				message.id,
				Date.now() + 1000,
			);
			state.storage.sql.exec("UPDATE messages SET delivery_status = 'delivered' WHERE id = ?", message.id);
		});

		const res = await publicRoute(handleTracking, pixel);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("image/gif");

		const after = await delivery(message.id);
		expect(after.body!.status).toBe("delivered");
		expect(after.body!.events.map((e) => e.type)).toContain("opened");
		expect((await list("SENT"))[0]).toMatchObject({ deliveryStatus: "delivered", opened: true });
	});
});

describe("clicks", () => {
	it("wraps a tracked link, redirects, and records the click", async () => {
		const { api, createDraft, list, delivery, sentMessage } = await setup(0);
		await trackingSettings({ enabled: true, trackByDefault: false });
		const draft = await createDraft({
			to: [{ name: "Bob", address: "bob@else.test" }],
			subject: "Link",
			html: trackedLink("https://example.net/page?a=1&amp;b=2"),
			trackOpens: true,
		});
		await send(`${api}/drafts/${draft.id}/send`, {});
		const html = String(outbox[0]!.html);
		const wrapped = urlIn(html, "/c/");

		// The stored copy keeps the original link.
		const threadId = (await list("SENT"))[0]!.id;
		const message = await sentMessage(threadId);
		expect(message.html).toContain('href="https://example.net/page?a=1&amp;b=2"');
		expect(message.html).not.toContain("/c/");

		const res = await publicRoute(handleClick, wrapped);
		expect(res.status).toBe(302);
		expect(res.headers.get("location")).toBe("https://example.net/page?a=1&b=2");
		expect(res.headers.get("referrer-policy")).toBe("no-referrer");
		expect(res.headers.get("cache-control")).toBe("no-store");

		const after = await delivery(message.id);
		const click = after.body!.events.find((e) => e.type === "clicked")!;
		expect(click).toMatchObject({ source: "redirect", url: "https://example.net/page?a=1&b=2" });
		expect(after.body!.status).toBe("sent");
		expect((await list("SENT"))[0]).toMatchObject({ clicked: true });
	});

	it("refuses a bad signature and never redirects off http(s)", async () => {
		const { api, createDraft, list, delivery, sentMessage } = await setup(0);
		await trackingSettings({ enabled: true, trackByDefault: false });
		const draft = await createDraft({
			to: [{ name: "Bob", address: "bob@else.test" }],
			subject: "Bad link",
			html: trackedLink("https://example.net/page"),
			trackOpens: true,
		});
		await send(`${api}/drafts/${draft.id}/send`, {});
		const wrapped = urlIn(String(outbox[0]!.html), "/c/");
		const message = await sentMessage((await list("SENT"))[0]!.id);

		const bad = wrapped.replace(/\.([A-Za-z0-9_-]{21})([A-Za-z0-9_-])(\?)/, (_m, head: string, last: string, q: string) => `.${head}${last === "A" ? "B" : "A"}${q}`);
		const res = await publicRoute(handleClick, bad);
		expect(res.status).toBe(302);
		expect(res.headers.get("location")).toBe("http://localhost/");
		expect((await delivery(message.id)).body!.events.some((e) => e.type === "clicked")).toBe(false);

		const dir = new URL(wrapped);
		dir.searchParams.set("u", "javascript:alert(1)");
		const unsafe = await publicRoute(handleClick, dir.toString());
		expect(unsafe.headers.get("location")).toBe("http://localhost/");
	});

	it("ignores a self-click from a signed-in mailbox member", async () => {
		const { api, createDraft, list, delivery, sentMessage } = await setup(0);
		await trackingSettings({ enabled: true, trackByDefault: false });
		const draft = await createDraft({
			to: [{ name: "Bob", address: "bob@else.test" }],
			subject: "Mine",
			html: trackedLink("https://example.net/page"),
			trackOpens: true,
		});
		await send(`${api}/drafts/${draft.id}/send`, {});
		const message = await sentMessage((await list("SENT"))[0]!.id);

		// AUTH_MODE=dev in tests: the header is present, and the dev user owns the mailbox.
		const res = await publicRoute(handleClick, urlIn(String(outbox[0]!.html), "/c/"), {
			headers: { "Cf-Access-Jwt-Assertion": "test" },
		});
		expect(res.status).toBe(302);
		expect((await delivery(message.id)).body!.events.some((e) => e.type === "clicked")).toBe(false);
	});

	it("leaves mailto:, anchors, javascript: and our own routes untouched", async () => {
		const { api, createDraft, sentMessage } = await setup(0);
		await trackingSettings({ enabled: true, trackByDefault: false });
		const html = [
			trackedLink("https://example.net/ok"),
			'<a href="mailto:bob@else.test">mail</a>',
			'<a href="#top">top</a>',
			'<a href="javascript:alert(1)">bad</a>',
			'<a href="/t/keep/this">already tracked</a>',
		].join("");
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Links", html, trackOpens: true });
		await send(`${api}/drafts/${draft.id}/send`, {});
		const sent = String(outbox[0]!.html);
		expect(sent).toMatch(/href="https?:\/\/[^"]+\/c\/[^"]+\?u=https%3A%2F%2Fexample\.net%2Fok"/);
		expect(sent).toContain('href="mailto:bob@else.test"');
		expect(sent).toContain('href="#top"');
		expect(sent).toContain('href="javascript:alert(1)"');
		expect(sent).toContain('href="/t/keep/this"');
		expect(sent.match(/javascript:/g)).toHaveLength(1);

		// The stored copy is exactly what was written.
		const thread = (await get<ThreadPage>(`${api}/threads?label=SENT`)).threads[0]!;
		expect((await sentMessage(thread.id)).html).toBe(html);
	});

	it("does not wrap anything when tracking is off", async () => {
		const { api, createDraft } = await setup(0);
		const html = trackedLink("https://example.net/page");
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Off", html, trackOpens: true });
		const result = await send(`${api}/drafts/${draft.id}/send`, {}).then((r) => r.json<SendResult>());
		expect(result.tracking).toBe("off");
		expect(String(outbox[0]!.html)).toBe(html);
	});

	it("signs one URL for one mailbox and message", async () => {
		const secret = "x".repeat(32);
		const token = await signClickToken(secret, "m", "id", "https://example.net/a");
		expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
		expect(await verifyClickToken(secret, "m", "id", "https://example.net/a", token)).toBe(true);
		expect(await verifyClickToken(secret, "m", "id", "https://example.net/b", token)).toBe(false);
		expect(await verifyClickToken(secret, "m", "other", "https://example.net/a", token)).toBe(false);
		expect(clickTrackingUrl("https://mail.example", "m", "id", token, "https://example.net/a")).toBe(
			`https://mail.example/c/m/id.${token}?u=https%3A%2F%2Fexample.net%2Fa`,
		);
	});
});

describe("bounce reports", () => {
	it("records a permanent bounce against the original message and keeps the report", async () => {
		const { mb, api, createDraft, list, delivery, sentMessage } = await setup(0);
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Bounced" });
		await send(`${api}/drafts/${draft.id}/send`, {});
		const message = await sentMessage((await list("SENT"))[0]!.id);

		await deliver(
			mb,
			dsn({ to: mb.address, reportId: "dsn-1@example.test", originalId: "sent-1@cfw.test", status: "5.1.1", recipient: "bob@else.test" }),
		);

		const after = await delivery(message.id);
		expect(after.body!.status).toBe("bounced");
		expect(after.body!.events.at(-1)).toMatchObject({
			type: "bounced",
			source: "dsn",
			recipient: "bob@else.test",
			errorCause: "5.1.1",
		});
		expect((await list("SENT"))[0]).toMatchObject({ deliveryStatus: "bounced" });
		// The report is ordinary mail, not swallowed by the ledger.
		expect((await list("INBOX")).map((t) => t.subject)).toContain("Undelivered Mail Returned to Sender");
	});

	it("records a 4.x.x report as a soft bounce", async () => {
		const { mb, api, createDraft, list, delivery, sentMessage } = await setup(0);
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Deferred" });
		await send(`${api}/drafts/${draft.id}/send`, {});
		const message = await sentMessage((await list("SENT"))[0]!.id);

		await deliver(
			mb,
			dsn({ to: mb.address, reportId: "dsn-4@example.test", originalId: "sent-1@cfw.test", status: "4.2.2", diagnostic: "452 4.2.2 mailbox full" }),
		);
		const after = await delivery(message.id);
		expect(after.body!.status).toBe("soft_bounced");
		expect(after.body!.events.at(-1)).toMatchObject({ type: "soft_bounced", errorCause: "4.2.2" });
	});

	it("ignores a forged report whose author does not match the reported recipient", async () => {
		const { mb, api, createDraft, delivery, sentMessage, list } = await setup(0);
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Still sent" });
		await send(`${api}/drafts/${draft.id}/send`, {});
		const message = await sentMessage((await list("SENT"))[0]!.id);

		// Authenticated, but for attacker.test, while it reports bob@else.test.
		await deliver(
			mb,
			dsn({
				to: mb.address,
				reportId: "dsn-forged@attacker.test",
				originalId: "sent-1@cfw.test",
				status: "5.1.1",
				authorDomain: "attacker.test",
			}),
		);
		expect((await delivery(message.id)).body!.status).toBe("sent");

		// An unauthenticated report from the right domain is not trusted either.
		await deliver(
			mb,
			dsn({
				to: mb.address,
				reportId: "dsn-unauthenticated@else.test",
				originalId: "sent-1@cfw.test",
				status: "5.1.1",
				authenticated: false,
			}),
		);
		expect((await delivery(message.id)).body!.status).toBe("sent");
	});

	it("ignores a report for a message this mailbox never sent", async () => {
		const { mb, api, createDraft, delivery } = await setup(0);
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Other" });
		await send(`${api}/drafts/${draft.id}/send`, {});
		await deliver(mb, dsn({ to: mb.address, originalId: "not-ours@else.test", status: "5.1.1" }));
		expect((await delivery(draft.id)).body!.status).toBe("sent");
	});

	it("does not let a report bounce a message this mailbox received", async () => {
		const { mb, list, detail, delivery } = await setup(0);
		await deliver(
			mb,
			eml({ to: mb.address, from: "Alice <alice@sender.test>", subject: "Already here", messageId: "received-forged@x.test" }),
		);
		const thread = (await list("INBOX"))[0]!;
		const received = (await detail(thread.id)).messages.find((m) => m.messageId === "received-forged@x.test")!;

		// A correspondent who knows the received Message-ID names it in a bounce.
		await deliver(mb, dsn({ to: mb.address, originalId: "received-forged@x.test", status: "5.1.1" }));
		const after = await delivery(received.id);
		expect(after.body!.status).not.toBe("bounced");
		expect(after.body!.events.filter((event) => event.type === "bounced")).toHaveLength(0);
	});

	it("caps the outcomes one report can add", async () => {
		const { mb, api, createDraft, list, delivery, sentMessage } = await setup(0);
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Many recipients" });
		await send(`${api}/drafts/${draft.id}/send`, {});
		const message = await sentMessage((await list("SENT"))[0]!.id);
		const blocks = Array.from(
			{ length: 300 },
			(_, i) => `Final-Recipient: rfc822; bob@else.test\r\nAction: failed\r\nStatus: 5.1.${i}\r\n`,
		).join("\r\n");
		const raw = [
			"From: Mail Delivery System <MAILER-DAEMON@else.test>",
			`To: ${mb.address}`,
			"Subject: Undelivered Mail Returned to Sender",
			"Message-ID: <dsn-many@example.test>",
			"Authentication-Results: mx.cloudflare.net; dmarc=pass",
			"MIME-Version: 1.0",
			'Content-Type: multipart/report; report-type=delivery-status; boundary="many"',
			"",
			"--many",
			"Content-Type: message/delivery-status",
			"",
			"Reporting-MTA: dns; mx.example.test",
			"Original-Message-ID: <sent-1@cfw.test>",
			"",
			blocks,
			"--many--",
			"",
		].join("\r\n");
		await deliver(mb, raw);
		const after = await delivery(message.id);
		expect(after.body!.status).toBe("bounced");
		expect(after.body!.events.filter((event) => event.type === "bounced").length).toBeLessThanOrEqual(100);
	});

	it("deduplicates a redelivered report", async () => {
		const { mb, api, createDraft, list, delivery, sentMessage } = await setup(0);
		const draft = await createDraft({ to: [{ name: "Bob", address: "bob@else.test" }], subject: "Twice" });
		await send(`${api}/drafts/${draft.id}/send`, {});
		const message = await sentMessage((await list("SENT"))[0]!.id);
		const raw = dsn({ to: mb.address, reportId: "dsn-twice@example.test", originalId: "sent-1@cfw.test", status: "5.1.1" });
		await deliver(mb, raw);
		// The same report redelivered: the ledger's dedupe key files it once.
		await deliver(mb, raw);
		const bounces = (await delivery(message.id)).body!.events.filter((e) => e.type === "bounced");
		expect(bounces).toHaveLength(1);
	});
});

describe("API and exports", () => {
	it("404s for a message that isn't in the mailbox", async () => {
		const { api } = await setup();
		expect((await call(`${api}/messages/${crypto.randomUUID()}/delivery`)).status).toBe(404);
	});

	it("keeps the mbox export free of click wrappers", async () => {
		const { api, createDraft, list } = await setup(0);
		await trackingSettings({ enabled: true, trackByDefault: false });
		const draft = await createDraft({
			to: [{ name: "Bob", address: "bob@else.test" }],
			subject: "Exported",
			html: trackedLink("https://example.net/keep"),
			trackOpens: true,
		});
		await send(`${api}/drafts/${draft.id}/send`, {});

		const res = await call(`${api}/export.mbox`);
		const mbox = await res.text();
		// The HTML part is base64 in the rebuilt MIME; decode it to inspect the link.
		const htmlPart = /Content-Type: text\/html; charset=utf-8\r?\nContent-Transfer-Encoding: base64\r?\n\r?\n([\s\S]*?)\r?\n--/.exec(mbox)?.[1]?.replace(/\s+/g, "");
		expect(htmlPart).toBeTruthy();
		const exportedHtml = atob(htmlPart!);
		expect(exportedHtml).toContain('href="https://example.net/keep"');
		expect(exportedHtml).not.toContain("/c/");
		expect(mbox).toContain("Subject: Exported");
		expect((await list("SENT"))[0]!.deliveryStatus).toBe("sent");
	});
});
