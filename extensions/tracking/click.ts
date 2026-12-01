/**
 * Click Tracking tokens and URLs.
 *
 * A click token is the same truncated HMAC as an open token, but over the
 * mailbox, the message and the target URL. The public redirect route can then
 * validate a link without a database lookup, and a token for one URL cannot be
 * reused for another.
 */

import { base64url, hmacKey } from "./pixel";

const encoder = new TextEncoder();
const TOKEN_BYTES = 16;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;

function tokenInput(mailboxId: string, messageId: string, url: string) {
	return encoder.encode(`${mailboxId}|${messageId}|${url}`);
}

/** The token for one link. Deterministic, so a retried send reuses the same URL. */
export async function signClickToken(secret: string, mailboxId: string, messageId: string, url: string): Promise<string> {
	const signature = await crypto.subtle.sign("HMAC", await hmacKey(secret), tokenInput(mailboxId, messageId, url));
	return base64url(new Uint8Array(signature).slice(0, TOKEN_BYTES));
}

/** Whether `token` is a valid signature for this mailbox, message and target URL. */
export async function verifyClickToken(secret: string, mailboxId: string, messageId: string, url: string, token: string): Promise<boolean> {
	if (!TOKEN_PATTERN.test(token)) return false;
	const expected = await signClickToken(secret, mailboxId, messageId, url);
	let diff = 0;
	for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ token.charCodeAt(i);
	return diff === 0;
}

/** `/c/<mailboxId>/<messageId>.<signature>?u=<encoded target>` */
export function clickTrackingUrl(origin: string, mailboxId: string, messageId: string, token: string, target: string): string {
	return `${origin.replace(/\/+$/, "")}/c/${mailboxId}/${messageId}.${token}?u=${encodeURIComponent(target)}`;
}

/**
 * Whether an HTML link should be wrapped. Only absolute http(s) links do; a
 * link that already points at our own `/c/` or `/t/` route is left alone (it is
 * already tracked, or is the pixel).
 */
export function isTrackableLink(url: string): boolean {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return false;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
	return !/^\/(?:c|t)\//.test(parsed.pathname);
}

/** A target a browser may be redirected to: http(s) only, never `javascript:` or `data:`. */
export function isSafeClickTarget(url: string): boolean {
	try {
		const parsed = new URL(url);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

/** The redirect every branch of the public click route returns. */
export function clickRedirect(location: string): Response {
	return new Response(null, {
		status: 302,
		headers: {
			Location: location,
			"Cache-Control": "no-store",
			"Referrer-Policy": "no-referrer",
		},
	});
}
