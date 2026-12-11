import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AnalyticsResponse } from "../shared/analytics";
import { analyticsWindow, authBucket, dayKey, DEFAULT_ANALYTICS_DAYS, DAY_MS, rate } from "../shared/analytics";
import type { CreateApiTokenResponse, DraftDetail } from "../shared/api";
import { transport } from "../workers/email/outbound";
import { handleInbound } from "../workers/email/inbound";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { getRegistry } from "../workers/registry/RegistryDO";
import { api } from "../workers/api";
import { eml, inbound, makeMailbox, PNG, type EmlOptions } from "./helpers";

const BASE = "http://localhost";
const ADMIN = env.ADMIN_EMAILS.split(",")[0]!;

const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const as = (email: string, path: string) => api.fetch(new Request(`${BASE}${path}`), { ...env, DEV_USER_EMAIL: email });

/** The analytics response for a mailbox, with a raw query string (e.g. `?days=7&tz=0`). */
const analytics = async (mailboxId: string, query = "") =>
	(await call(`/api/mailboxes/${mailboxId}/analytics${query}`)).json<AnalyticsResponse>();

let outbox: EmailMessageBuilder[] = [];
const realSend = transport.send;

beforeEach(async () => {
	outbox = [];
	// A stable provider Message-ID per send, so DSNs can name it.
	transport.send = async (_env, message) => {
		outbox.push(message);
		return { messageId: `<sent-${outbox.length}@cfw.test>` };
	};
	await tracking({ enabled: false, trackByDefault: false });
});

afterEach(() => {
	transport.send = realSend;
});

const tracking = (body: unknown) => send("/api/extensions/tracking", body, "PUT");

async function setup(undoSendSeconds = 0) {
	const mb = await makeMailbox();
	const base = `/api/mailboxes/${mb.id}`;
	expect((await send(`${base}/settings`, { undoSendSeconds, spamFilter: false }, "PATCH")).status).toBe(200);
	const stub = getMailbox(env, mb.id);
	const sendMail = async (subject: string, body: object = {}) => {
		const res = await send(`${base}/drafts`, {
			to: [{ name: "Bob", address: "bob@else.test" }],
			subject,
			html: "<p>Hi</p>",
			...body,
		});
		expect(res.status).toBe(201);
		const draft = await res.json<DraftDetail>();
		expect((await send(`${base}/drafts/${draft.id}/send`, {})).status).toBe(200);
		return draft;
	};
	const modify = async (messageId: string, addLabelIds: string[], removeLabelIds: string[]) => {
		const res = await send(`${base}/messages/modify`, { changes: [{ messageId, addLabelIds, removeLabelIds }] });
		expect(res.status).toBe(200);
	};
	return { mb, base, stub, sendMail, modify };
}

/** Files one inbound message addressed to the mailbox (or a given alias). */
async function deliver(mb: { address: string }, opts: Omit<EmlOptions, "to"> & { to?: string } = {}) {
	const to = opts.to ?? mb.address;
	const { message, rejected } = inbound(eml({ ...opts, to }), to);
	await handleInbound(message, env);
	expect(rejected).toEqual([]);
}

async function messageIdOf(mailboxId: string, subject: string): Promise<string> {
	return runInDurableObject(getMailbox(env, mailboxId), (_instance, state) =>
		state.storage.sql.exec<{ id: string }>("SELECT id FROM messages WHERE subject = ? LIMIT 1", subject).one().id,
	);
}

async function setSentAt(mailboxId: string, id: string, at: number): Promise<void> {
	await runInDurableObject(getMailbox(env, mailboxId), (_instance, state) => {
		state.storage.sql.exec("UPDATE messages SET sent_at = ? WHERE id = ?", at, id);
	});
}

async function setReceivedAt(mailboxId: string, id: string, at: number): Promise<void> {
	await runInDurableObject(getMailbox(env, mailboxId), (_instance, state) => {
		state.storage.sql.exec("UPDATE messages SET received_at = ? WHERE id = ?", at, id);
	});
}

async function providerMessageId(mailboxId: string, id: string): Promise<string> {
	return runInDurableObject(getMailbox(env, mailboxId), (_instance, state) =>
		state.storage.sql.exec<{ message_id: string }>("SELECT message_id FROM messages WHERE id = ?", id).one().message_id,
	);
}

/** A lifecycle outcome no local test path produces (a provider or a refused attempt). */
async function setStatus(mailboxId: string, id: string, status: string): Promise<void> {
	await runInDurableObject(getMailbox(env, mailboxId), (_instance, state) => {
		state.storage.sql.exec(
			`INSERT INTO delivery_events (id, email_id, type, source, occurred_at) VALUES (?, ?, ?, 'provider', ?)`,
			crypto.randomUUID(),
			id,
			status,
			Date.now(),
		);
		state.storage.sql.exec("UPDATE messages SET delivery_status = ? WHERE id = ?", status, id);
	});
}

async function newToken(scopes: string[]): Promise<CreateApiTokenResponse> {
	const res = await send("/api/tokens", { name: "Analytics reader", email: ADMIN, scopes });
	expect(res.status).toBe(201);
	return res.json<CreateApiTokenResponse>();
}

describe("analytics helpers", () => {
	it("computes rates and nulls a zero denominator", () => {
		expect(rate(1, 4)).toBe(0.25);
		expect(rate(0, 3)).toBe(0);
		expect(rate(3, 0)).toBeNull();
		expect(rate(0, 0)).toBeNull();
	});

	it("keys days in the caller's offset", () => {
		expect(dayKey(0, 0)).toBe("1970-01-01");
		// UTC-1 (offset 60) is still 31 December 1969 at the epoch.
		expect(dayKey(0, 60)).toBe("1969-12-31");
		// UTC+1 (offset -60) is already 1 January 1970 01:00.
		expect(dayKey(0, -60)).toBe("1970-01-01");
	});

	it("builds a zero-filled local window ending now", () => {
		const now = Date.UTC(2026, 4, 20, 15, 30);
		const window = analyticsWindow(7, 60, now);
		expect(window.days).toBe(7);
		expect(window.end).toBe(now);
		expect(window.dates).toHaveLength(7);
		expect(window.dates.at(-1)).toBe("2026-05-20");
		expect(window.dates[0]).toBe("2026-05-14");
		// Start is local midnight (UTC-1): 14 May 01:00 UTC.
		expect(window.start).toBe(Date.UTC(2026, 4, 14, 1, 0));
		expect(window.dates[0]).toBe(dayKey(window.start, 60));
		expect(DEFAULT_ANALYTICS_DAYS).toBe(30);
	});

	it("buckets authentication verdicts without guessing", () => {
		expect(authBucket("pass")).toBe("pass");
		expect(authBucket("PASS")).toBe("pass");
		for (const verdict of ["fail", "softfail", "permerror", "temperror"]) expect(authBucket(verdict)).toBe("fail");
		for (const verdict of ["none", null, undefined, ""]) expect(authBucket(verdict)).toBe("none");
		for (const verdict of ["neutral", "policy", "unknown"]) expect(authBucket(verdict)).toBe("other");
	});
});

describe("analytics aggregates", () => {
	it("reports sent, delivery, engagement, folders, authentication, senders and usage", async () => {
		const { mb, stub, sendMail, modify } = await setup(0);
		await tracking({ enabled: true, trackByDefault: false });
		const now = Date.now();
		const alias = `team@${mb.domain}`;
		expect((await getRegistry(env).createAlias(alias, mb.id)).ok).toBe(true);

		// --- Sent cohort: one message per delivery outcome, plus opens and clicks.
		const s1 = await sendMail("Sent 1", { trackOpens: true });
		await stub.recordOpen(s1.id);
		await setStatus(mb.id, s1.id, "delivered");

		const s2 = await sendMail("Sent 2");
		await stub.recordClick(s2.id, "https://example.net/a");
		await stub.recordClick(s2.id, "https://example.net/a");
		await stub.recordClick(s2.id, "https://example.net/b");
		await setStatus(mb.id, s2.id, "delivered");

		const s3 = await sendMail("Sent 3");
		await stub.recordDeliveryReport({
			originalMessageId: await providerMessageId(mb.id, s3.id),
			reportMessageId: "dsn-1@else.test",
			reports: [{ recipient: "bob@else.test", status: "5.1.1", diagnostic: null, action: "failed" }],
		});

		const s4 = await sendMail("Sent 4");
		await stub.recordDeliveryReport({
			originalMessageId: await providerMessageId(mb.id, s4.id),
			reportMessageId: "dsn-2@else.test",
			reports: [{ recipient: "bob@else.test", status: "4.2.2", diagnostic: null, action: "delayed" }],
		});

		const s5 = await sendMail("Sent 5");
		await setStatus(mb.id, s5.id, "complained");
		const s6 = await sendMail("Sent 6");
		await setStatus(mb.id, s6.id, "rejected");
		const s7 = await sendMail("Sent 7");
		await setStatus(mb.id, s7.id, "failed");
		await sendMail("Sent 8"); // still "sent": pending

		const sent = [s1, s2, s3, s4, s5, s6, s7];
		for (const [index, draft] of sent.entries()) await setSentAt(mb.id, draft.id, now - index * 60_000);
		await setSentAt(mb.id, (await messageIdOf(mb.id, "Sent 8")), now - 7 * 60_000);

		// --- Received cohort: every folder once, one alias delivery, mixed auth.
		await deliver(mb, {
			subject: "R1",
			from: "Alice <alice@sender.test>",
			messageId: "r1@else.test",
			extraHeaders: ["Authentication-Results: mx.cloudflare.net; spf=pass dkim=pass dmarc=pass"],
			attachments: [{ filename: "a.png", mimeType: "image/png", content: PNG }],
		});
		await deliver(mb, {
			to: alias,
			subject: "R2",
			from: "Alice New <alice@sender.test>",
			messageId: "r2@else.test",
			extraHeaders: ["Authentication-Results: mx.cloudflare.net; spf=fail dkim=none dmarc=softfail"],
		});
		await deliver(mb, {
			subject: "R3",
			from: "Bob <bob@sender.test>",
			messageId: "r3@else.test",
			extraHeaders: ["Authentication-Results: mx.cloudflare.net; spf=neutral dkim=pass dmarc=permerror"],
		});
		await deliver(mb, { subject: "R4", from: "Carol <carol@sender.test>", messageId: "r4@else.test" });
		await deliver(mb, {
			subject: "R5",
			from: "Dave <dave@sender.test>",
			messageId: "r5@else.test",
			extraHeaders: ["Authentication-Results: mx.cloudflare.net; spf=temperror dkim=pass dmarc=none"],
		});
		await deliver(mb, {
			subject: "R6",
			from: "Erin <erin@sender.test>",
			messageId: "r6@else.test",
			extraHeaders: ["Authentication-Results: mx.cloudflare.net; spf=pass dkim=softfail dmarc=fail"],
		});

		const r = (name: string) => messageIdOf(mb.id, name);
		await setReceivedAt(mb.id, await r("R1"), now - 10 * 3_600_000);
		await setReceivedAt(mb.id, await r("R2"), now - 9 * 3_600_000);
		await setReceivedAt(mb.id, await r("R3"), now - 8 * 3_600_000);
		await setReceivedAt(mb.id, await r("R4"), now - 7 * 3_600_000);
		await setReceivedAt(mb.id, await r("R5"), now - 6 * 3_600_000);
		await setReceivedAt(mb.id, await r("R6"), now - 5 * 3_600_000);

		await modify(await r("R3"), ["SPAM"], ["INBOX"]);
		await modify(await r("R4"), ["SCREENER"], ["INBOX"]);
		await modify(await r("R5"), ["TRASH"], ["INBOX"]);
		await modify(await r("R6"), [], ["INBOX", "UNREAD"]); // archived and read
		await modify(await r("R2"), [], ["UNREAD"]);

		const report = await analytics(mb.id, "?days=30&tz=0");
		expect(report.window).toMatchObject({ days: 30, tzOffsetMinutes: 0 });
		expect(report.window.dates).toHaveLength(30);

		const { overview, engagement, inbound, usage } = report;
		expect(overview).toMatchObject({
			sent: 8,
			delivered: 2,
			bounced: 1,
			failed: 1,
			rejected: 1,
			complained: 1,
			pending: 2, // soft_bounced + still sent
			opened: 1,
			clicked: 1,
			received: 6,
		});
		expect(overview.rates).toEqual({ delivery: 0.25, bounce: 0.125, complaint: 0.125, open: 0.5, click: 0.5 });
		expect(overview.timeseries).toHaveLength(30);
		expect(overview.timeseries.reduce((total, day) => total + day.sent, 0)).toBe(8);
		expect(overview.timeseries.reduce((total, day) => total + day.received, 0)).toBe(6);

		expect(engagement.totals).toEqual({ sent: 8, delivered: 2, opened: 1, clicked: 1, openRate: 0.5, clickRate: 0.5 });
		expect(engagement.messages).toHaveLength(8);
		expect(engagement.messages[0]!.subject).toBe("Sent 1"); // newest
		expect(engagement.messages.find((message) => message.subject === "Sent 1")).toMatchObject({
			status: "delivered",
			opens: 1,
			clicks: 0,
			recipientCount: 1,
		});
		expect(engagement.messages.find((message) => message.subject === "Sent 2")).toMatchObject({
			status: "delivered",
			opens: 0,
			clicks: 2,
			recipientCount: 1,
		});
		expect(engagement.messages.find((message) => message.subject === "Sent 2")!.lastClickedAt).toEqual(expect.any(Number));
		expect(engagement.messages.find((message) => message.subject === "Sent 3")).toMatchObject({ status: "bounced" });
		expect(engagement.messages.find((message) => message.subject === "Sent 4")).toMatchObject({ status: "soft_bounced" });
		expect(engagement.messages.find((message) => message.subject === "Sent 8")).toMatchObject({ status: "sent" });

		expect(engagement.links).toHaveLength(2);
		expect(engagement.links.find((link) => link.url === "https://example.net/a")).toMatchObject({ clicks: 1 });
		expect(engagement.links.find((link) => link.url === "https://example.net/b")).toMatchObject({ clicks: 1 });
		// The last click was on /b, so the newest activity sorts first.
		expect(engagement.links[0]!.url).toBe("https://example.net/b");

		expect(inbound.received).toBe(6);
		expect(inbound.unread).toBe(4);
		expect(inbound.folders).toEqual({ inbox: 2, spam: 1, screener: 1, trash: 1, archive: 1 });
		expect(inbound.auth).toEqual({
			spf: { pass: 2, fail: 2, none: 1, other: 1 },
			dkim: { pass: 3, fail: 1, none: 2, other: 0 },
			dmarc: { pass: 1, fail: 3, none: 2, other: 0 },
		});
		expect(inbound.topSenders).toHaveLength(5);
		expect(inbound.topSenders[0]).toMatchObject({ address: "alice@sender.test", name: "Alice New", count: 2 });
		expect(inbound.topRecipients).toEqual([
			{ address: mb.address, count: 5 },
			{ address: alias, count: 1 },
		]);

		expect(usage).toMatchObject({ messages: 14, sent: 8, received: 6, attachments: { count: 1, bytes: PNG.byteLength } });
		expect(usage.messageBytes).toBeGreaterThan(0);
		expect(usage.databaseBytes).toBeGreaterThan(0);
		expect(usage.databaseLimitBytes).toBeGreaterThan(0);
	});

	it("gives folder precedence to the inbox when a message carries several labels", async () => {
		const { mb, modify } = await setup();
		await deliver(mb, { subject: "Both", messageId: "both@else.test" });
		await deliver(mb, { subject: "Spam only", messageId: "spam@else.test" });
		const both = await messageIdOf(mb.id, "Both");
		const spam = await messageIdOf(mb.id, "Spam only");
		await modify(both, ["SPAM", "SCREENER", "TRASH"], []);
		await modify(spam, ["SPAM"], ["INBOX"]);

		const report = await analytics(mb.id, "?days=7&tz=0");
		expect(report.inbound.folders).toEqual({ inbox: 1, spam: 1, screener: 0, trash: 0, archive: 0 });
	});
});

describe("analytics windows", () => {
	it("excludes mail outside the window and includes the start boundary", async () => {
		const { mb, sendMail } = await setup();
		const start = analyticsWindow(7, 0, Date.now()).start;

		await sendMail("Inside");
		await sendMail("Before");
		await sendMail("Future");
		await setSentAt(mb.id, await messageIdOf(mb.id, "Inside"), start);
		await setSentAt(mb.id, await messageIdOf(mb.id, "Before"), start - 1);
		await setSentAt(mb.id, await messageIdOf(mb.id, "Future"), Date.now() + 3_600_000);

		const week = await analytics(mb.id, "?days=7&tz=0");
		expect(week.overview.sent).toBe(1);
		expect(week.overview.timeseries[0]!.date).toBe(dayKey(start, 0));
		expect(week.overview.timeseries[0]!.sent).toBe(1);

		const month = await analytics(mb.id, "?days=30&tz=0");
		expect(month.overview.sent).toBe(2); // inside + the one just before the week's start
	});

	it("moves a message to another local day when the offset changes", async () => {
		const { mb, sendMail } = await setup();
		await sendMail("Shifted");
		const sentAt = Date.now() - 3 * DAY_MS;
		await setSentAt(mb.id, await messageIdOf(mb.id, "Shifted"), sentAt);

		const west = await analytics(mb.id, "?days=7&tz=840"); // UTC-14
		const east = await analytics(mb.id, "?days=7&tz=-720"); // UTC+12
		const westKey = dayKey(sentAt, 840);
		const eastKey = dayKey(sentAt, -720);
		expect(westKey).not.toBe(eastKey); // 26 hours apart, so always different dates

		const westPoint = west.overview.timeseries.find((day) => day.date === westKey)!;
		const eastPoint = east.overview.timeseries.find((day) => day.date === eastKey)!;
		expect(westPoint.sent).toBe(1);
		expect(eastPoint.sent).toBe(1);
		expect(west.overview.timeseries.filter((day) => day.date !== westKey).every((day) => day.sent === 0)).toBe(true);
		expect(west.overview.timeseries).toHaveLength(7);
		expect(east.overview.timeseries).toHaveLength(7);
	});
});

describe("analytics limits", () => {
	it("keeps the newest 100 sent messages and groups links", async () => {
		const { mb, stub } = await setup();
		const now = Date.now();
		for (let i = 0; i < 101; i++) {
			const result = await stub.importMessage({
				id: `bulk-${i}`,
				messageId: `bulk-${i}@else.test`,
				inReplyTo: null,
				references: [],
				from: { name: "Me", address: mb.address },
				to: [{ name: "Bob", address: "bob@else.test" }],
				cc: [],
				bcc: [],
				replyTo: [],
				subject: `Bulk ${String(i).padStart(3, "0")}`,
				sentAt: now - i * 1000,
				receivedAt: now - i * 1000,
				text: "hi",
				html: null,
				htmlKey: null,
				rawKey: null,
				size: 16,
				authResults: null,
				attachments: [],
				labelIds: ["SENT"],
			});
			expect(result.status).toBe("stored");
		}

		await stub.recordClick("bulk-0", "https://example.net/a");
		await stub.recordClick("bulk-1", "https://example.net/a");
		await stub.recordClick("bulk-2", "https://example.net/b");

		const report = await analytics(mb.id, "?days=7&tz=0");
		expect(report.overview.sent).toBe(101);
		expect(report.engagement.messages).toHaveLength(100);
		expect(report.engagement.messages[0]!.subject).toBe("Bulk 000");
		expect(report.engagement.messages.at(-1)!.subject).toBe("Bulk 099");
		expect(report.engagement.links).toEqual([
			{ url: "https://example.net/b", clicks: 1, lastClickedAt: expect.any(Number) },
			{ url: "https://example.net/a", clicks: 2, lastClickedAt: expect.any(Number) },
		]);
	});
});

describe("click ledger bounds", () => {
	it("collapses repeat clicks and caps the rows one message can add", async () => {
		const { mb, stub, sendMail } = await setup(0);
		const message = await sendMail("Click bomb");

		for (let i = 0; i < 50; i++) await stub.recordClick(message.id, "https://example.net/same");
		let report = await analytics(mb.id);
		expect(report.engagement.messages.find((entry) => entry.subject === "Click bomb")).toMatchObject({ clicks: 1 });

		// Different targets do not dedupe, but the per-message ceiling still holds.
		for (let i = 0; i < 250; i++) await stub.recordClick(message.id, `https://example.net/${i}`);
		report = await analytics(mb.id);
		expect(report.engagement.messages.find((entry) => entry.subject === "Click bomb")).toMatchObject({ clicks: 200 });
	});
});

describe("empty analytics", () => {
	it("returns zeros, null rates and every window day", async () => {
		const mb = await makeMailbox();
		const report = await analytics(mb.id);
		expect(report.window.days).toBe(DEFAULT_ANALYTICS_DAYS);
		expect(report.window.dates).toHaveLength(30);

		expect(report.overview).toMatchObject({
			sent: 0,
			delivered: 0,
			bounced: 0,
			failed: 0,
			rejected: 0,
			complained: 0,
			pending: 0,
			opened: 0,
			clicked: 0,
			received: 0,
		});
		expect(report.overview.rates).toEqual({ delivery: null, bounce: null, complaint: null, open: null, click: null });
		expect(report.overview.timeseries).toHaveLength(30);
		expect(report.overview.timeseries.every((day) => Object.values(day).every((value) => value === 0 || typeof value === "string"))).toBe(true);
		expect(report.engagement.totals).toEqual({ sent: 0, delivered: 0, opened: 0, clicked: 0, openRate: null, clickRate: null });
		expect(report.engagement.messages).toEqual([]);
		expect(report.engagement.links).toEqual([]);
		expect(report.inbound).toMatchObject({
			received: 0,
			unread: 0,
			folders: { inbox: 0, spam: 0, screener: 0, trash: 0, archive: 0 },
			topSenders: [],
			topRecipients: [],
		});
		expect(report.inbound.auth).toEqual({
			spf: { pass: 0, fail: 0, none: 0, other: 0 },
			dkim: { pass: 0, fail: 0, none: 0, other: 0 },
			dmarc: { pass: 0, fail: 0, none: 0, other: 0 },
		});
		expect(report.usage).toMatchObject({ messages: 0, messageBytes: 0, attachments: { count: 0, bytes: 0 }, sent: 0, received: 0 });
	});

	it("rejects an unsupported range or offset", async () => {
		const mb = await makeMailbox();
		const base = `/api/mailboxes/${mb.id}/analytics`;
		for (const query of ["?days=14", "?days=abc", "?tz=5000", "?tz=0.5"]) {
			expect((await call(`${base}${query}`)).status, query).toBe(400);
		}
	});
});

describe("analytics access", () => {
	it("lets a viewer read but keeps outsiders out", async () => {
		const mb = await makeMailbox();
		const viewer = "analytics-viewer@example.test";
		expect((await getRegistry(env).setMember(mb.id, viewer, "viewer")).ok).toBe(true);
		expect((await as(viewer, `/api/mailboxes/${mb.id}/analytics?days=7&tz=0`)).status).toBe(200);
		expect((await as("outside@example.test", `/api/mailboxes/${mb.id}/analytics`)).status).toBe(404);
	});

	it("lets a token with mail:read read analytics and refuses one without it", async () => {
		const mb = await makeMailbox();
		const reader = await newToken(["mail:read"]);
		const ok = await call(`/api/mailboxes/${mb.id}/analytics?days=7&tz=0`, { headers: { authorization: `Bearer ${reader.token}` } });
		expect(ok.status).toBe(200);
		expect((await ok.json<AnalyticsResponse>()).window.days).toBe(7);

		const drafter = await newToken(["mail:draft"]);
		const denied = await call(`/api/mailboxes/${mb.id}/analytics`, { headers: { authorization: `Bearer ${drafter.token}` } });
		expect(denied.status).toBe(403);
	});
});
