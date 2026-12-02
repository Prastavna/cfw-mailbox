/**
 * The Analytics contract and its date math, shared by the Worker, the browser
 * and the tests. Everything here is pure: no storage, no clock of its own (the
 * caller passes `now`), so the window and the day buckets can be pinned exactly.
 *
 * The data is local to the mailbox. Delivery figures come from our own ledger
 * (`delivery_events` / `messages.delivery_status`); Cloudflare confirmation and
 * DMARC reports are not part of it.
 */

import type { DeliveryStatus } from "./delivery";

/** The only ranges Analytics offers. */
export type AnalyticsDays = 7 | 30 | 90;
export const ANALYTICS_DAYS: readonly AnalyticsDays[] = [7, 30, 90];
export const DEFAULT_ANALYTICS_DAYS: AnalyticsDays = 30;

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A range in UTC milliseconds: `[start, end)`. `start` is the local midnight
 * `days - 1` days before today, and `end` is the instant the answer was built,
 * so the last day is today's partial one.
 *
 * `tzOffsetMinutes` is the browser's `Date#getTimezoneOffset()` (positive west
 * of UTC), the same convention search uses: local time is UTC minus the offset.
 */
export interface AnalyticsWindow {
	days: AnalyticsDays;
	start: number;
	end: number;
	tzOffsetMinutes: number;
	/** Local `YYYY-MM-DD` for every day in the window, oldest first. */
	dates: string[];
}

/** `YYYY-MM-DD` of an instant in the caller's local offset. */
export function dayKey(ms: number, tzOffsetMinutes: number): string {
	return new Date(ms - tzOffsetMinutes * 60_000).toISOString().slice(0, 10);
}

/** The window `[local midnight days-1 days ago, now)`, with every day key it covers. */
export function analyticsWindow(days: AnalyticsDays, tzOffsetMinutes: number, now: number): AnalyticsWindow {
	const offset = tzOffsetMinutes * 60_000;
	// Local midnight today, expressed as a UTC instant.
	const today = Math.floor((now - offset) / DAY_MS) * DAY_MS + offset;
	const start = today - (days - 1) * DAY_MS;
	const dates: string[] = [];
	for (let i = 0; i < days; i++) dates.push(dayKey(start + i * DAY_MS, tzOffsetMinutes));
	return { days, start, end: now, tzOffsetMinutes, dates };
}

/** A fraction in [0,1], or null when there is nothing to divide by. */
export function rate(numerator: number, denominator: number): number | null {
	return denominator > 0 ? numerator / denominator : null;
}

// ---- Authentication verdicts ----------------------------------------------

export type AuthBucket = "pass" | "fail" | "none" | "other";

/** Verdicts that authenticate the message. */
export const AUTH_PASS_VERDICTS = ["pass"] as const;
/** Verdicts that don't, permanently or temporarily. */
export const AUTH_FAIL_VERDICTS = ["fail", "softfail", "permerror", "temperror"] as const;
/** No usable verdict: an explicit `none`, or nothing recorded at all. */
export const AUTH_NONE_VERDICTS = ["none", ""] as const;

/**
 * Buckets a raw SPF/DKIM/DMARC verdict. Anything unknown (a method we don't
 * recognise, `neutral`, a future keyword) is `other`, never silently `pass`.
 */
export function authBucket(verdict: string | null | undefined): AuthBucket {
	const value = verdict?.trim().toLowerCase() ?? "";
	if ((AUTH_PASS_VERDICTS as readonly string[]).includes(value)) return "pass";
	if ((AUTH_FAIL_VERDICTS as readonly string[]).includes(value)) return "fail";
	if ((AUTH_NONE_VERDICTS as readonly string[]).includes(value)) return "none";
	return "other";
}

export interface AnalyticsAuthCounts {
	pass: number;
	fail: number;
	none: number;
	other: number;
}

export type AuthMethod = "spf" | "dkim" | "dmarc";
export const AUTH_METHODS: readonly AuthMethod[] = ["spf", "dkim", "dmarc"];

// ---- The response ----------------------------------------------------------

export interface AnalyticsRates {
	delivery: number | null;
	bounce: number | null;
	complaint: number | null;
	open: number | null;
	click: number | null;
}

/** One local day of the overview series; every window day is present, zero-filled. */
export interface AnalyticsTimeseriesPoint {
	date: string;
	sent: number;
	delivered: number;
	bounced: number;
	failed: number;
	opened: number;
	clicked: number;
	received: number;
}

export interface AnalyticsOverview {
	sent: number;
	delivered: number;
	bounced: number;
	failed: number;
	rejected: number;
	complained: number;
	pending: number;
	opened: number;
	clicked: number;
	received: number;
	rates: AnalyticsRates;
	timeseries: AnalyticsTimeseriesPoint[];
}

/** One sent message in the window, newest first. */
export interface AnalyticsMessage {
	id: string;
	threadId: string;
	subject: string;
	sentAt: number;
	recipientCount: number;
	status: DeliveryStatus | null;
	opens: number;
	lastOpenedAt: number | null;
	clicks: number;
	lastClickedAt: number | null;
}

export interface AnalyticsLink {
	url: string;
	clicks: number;
	lastClickedAt: number;
}

export interface AnalyticsEngagement {
	totals: {
		sent: number;
		delivered: number;
		opened: number;
		clicked: number;
		openRate: number | null;
		clickRate: number | null;
	};
	messages: AnalyticsMessage[];
	links: AnalyticsLink[];
}

export interface AnalyticsFolderCounts {
	inbox: number;
	spam: number;
	screener: number;
	trash: number;
	archive: number;
}

export interface AnalyticsTopSender {
	address: string;
	name: string;
	count: number;
	lastAt: number;
}

export interface AnalyticsTopRecipient {
	address: string;
	count: number;
}

export interface AnalyticsInbound {
	received: number;
	unread: number;
	folders: AnalyticsFolderCounts;
	auth: Record<AuthMethod, AnalyticsAuthCounts>;
	topSenders: AnalyticsTopSender[];
	topRecipients: AnalyticsTopRecipient[];
}

export interface AnalyticsUsage {
	messages: number;
	messageBytes: number;
	databaseBytes: number;
	databaseLimitBytes: number;
	attachments: { count: number; bytes: number };
	/** The sent / received cohorts for this window. */
	sent: number;
	received: number;
}

/** `GET /api/mailboxes/:id/analytics?days=30&tz=0` */
export interface AnalyticsResponse {
	window: AnalyticsWindow;
	overview: AnalyticsOverview;
	engagement: AnalyticsEngagement;
	inbound: AnalyticsInbound;
	usage: AnalyticsUsage;
}
