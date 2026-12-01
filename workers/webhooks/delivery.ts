import type { WebhookEventType } from "../../shared/webhooks";

/**
 * Signing and retry rules for webhook deliveries.
 *
 * The signature is `v1=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>`.
 * The timestamp is seconds since the epoch and is sent in `X-Mailbox-Timestamp`;
 * a receiver should reject anything older than a few minutes so a captured
 * request can't be replayed.
 */

/** The request times out after this; an endpoint that hangs counts as a failure. */
export const WEBHOOK_TIMEOUT_MS = 10_000;

/** One initial attempt plus five retries. */
export const WEBHOOK_MAX_ATTEMPTS = 6;

/** Waits before attempts 2…6: 1m, 5m, 30m, 2h, 6h. */
export const WEBHOOK_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000] as const;

/** How long one attempt leases a row, so an alarm and a manual retry can't both send it. */
export const WEBHOOK_CLAIM_MS = 60_000;

/** An endpoint stops itself after this many consecutive failed attempts… */
export const WEBHOOK_DISABLE_AFTER_FAILURES = 20;
/** …spread over at least this long, so a burst of retries alone can't disable it. */
export const WEBHOOK_DISABLE_AFTER_MS = 12 * 60 * 60_000;

/** Only these ledger types become webhooks. The rest are progress, not outcomes. */
export const DELIVERY_WEBHOOK_TYPES: Partial<Record<string, WebhookEventType>> = {
	sent: "message.sent",
	failed: "message.delivery_failed",
	rejected: "message.delivery_failed",
	bounced: "message.bounced",
	opened: "message.opened",
	clicked: "message.clicked",
};

const encoder = new TextEncoder();

function toHex(bytes: ArrayBuffer): string {
	return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The lowercase hex signature for one body and timestamp (seconds). */
export async function webhookSignature(secret: string, timestamp: number, body: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	return toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${body}`)));
}

/** The `X-Mailbox-Signature` header value. */
export async function signatureHeader(secret: string, timestamp: number, body: string): Promise<string> {
	return `v1=${await webhookSignature(secret, timestamp, body)}`;
}

/** Headers every delivery carries. */
export async function webhookHeaders(input: {
	secret: string;
	eventType: WebhookEventType;
	deliveryId: string;
	timestamp: number;
	attempt: number;
	body: string;
}): Promise<Record<string, string>> {
	return {
		"content-type": "application/json",
		"user-agent": "cfw-mailbox-webhooks/1",
		"x-mailbox-event": input.eventType,
		"x-mailbox-delivery": input.deliveryId,
		"x-mailbox-timestamp": String(input.timestamp),
		"x-mailbox-attempt": String(input.attempt),
		"x-mailbox-signature": await signatureHeader(input.secret, input.timestamp, input.body),
	};
}

export interface WebhookFailureState {
	consecutiveFailures: number;
	failingSince: number | null;
	disabledAt: number | null;
}

export interface NextFailureState extends WebhookFailureState {
	/** True on the attempt that crossed both thresholds; the endpoint should stop. */
	disable: boolean;
}

/** Advances an endpoint's failure streak after one failed attempt. */
export function nextFailureState(state: WebhookFailureState, now: number): NextFailureState {
	const consecutiveFailures = state.consecutiveFailures + 1;
	const failingSince = state.failingSince ?? now;
	const disable =
		state.disabledAt === null &&
		consecutiveFailures >= WEBHOOK_DISABLE_AFTER_FAILURES &&
		now - failingSince >= WEBHOOK_DISABLE_AFTER_MS;
	return { consecutiveFailures, failingSince, disabledAt: disable ? now : state.disabledAt, disable };
}

/** Clears the streak after a successful attempt. */
export function resetFailureState(): WebhookFailureState {
	return { consecutiveFailures: 0, failingSince: null, disabledAt: null };
}

/** When the next attempt is due, or null when this one was the last. */
export function nextAttemptAtFor(attempts: number, now: number): number | null {
	if (attempts >= WEBHOOK_MAX_ATTEMPTS) return null;
	return now + (WEBHOOK_RETRY_DELAYS_MS[attempts - 1] ?? WEBHOOK_RETRY_DELAYS_MS[WEBHOOK_RETRY_DELAYS_MS.length - 1]!);
}
