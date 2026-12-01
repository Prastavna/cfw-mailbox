/**
 * Open Tracking tokens and the 1×1 pixel.
 *
 * A token is a truncated HMAC over the mailbox and message IDs, so the public
 * pixel route can validate a request without a database lookup, and without
 * letting anyone record opens for a message they don't have the URL for.
 */

const encoder = new TextEncoder();
const TOKEN_BYTES = 16;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const keyCache = new Map<string, Promise<CryptoKey>>();

/** A transparent 1×1 GIF. */
export const PIXEL_GIF = new Uint8Array([
	0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0x21, 0xf9, 0x04, 0x01, 0x00, 0x00,
	0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b,
]);

/** The extension is usable only when a secret is configured. */
export function isTrackingReady(env: { TRACKING_SECRET?: string | null }): boolean {
	return typeof env.TRACKING_SECRET === "string" && env.TRACKING_SECRET.length >= 16;
}

export function hmacKey(secret: string): Promise<CryptoKey> {
	let key = keyCache.get(secret);
	if (!key) {
		key = crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
		keyCache.set(secret, key);
	}
	return key;
}

export function base64url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function tokenInput(mailboxId: string, messageId: string) {
	return encoder.encode(`v1:${mailboxId}:${messageId}`);
}

/** The token for one message. Deterministic, so a retried send reuses it. */
export async function signTrackingToken(secret: string, mailboxId: string, messageId: string): Promise<string> {
	const signature = await crypto.subtle.sign("HMAC", await hmacKey(secret), tokenInput(mailboxId, messageId));
	return base64url(new Uint8Array(signature).slice(0, TOKEN_BYTES));
}

/** Whether `token` is a valid signature for this mailbox and message. */
export async function verifyTrackingToken(secret: string, mailboxId: string, messageId: string, token: string): Promise<boolean> {
	if (!TOKEN_PATTERN.test(token)) return false;
	const expected = await signTrackingToken(secret, mailboxId, messageId);
	// The token is public (it travels in the email), so this only needs to avoid
	// an obvious early-exit; it is not a secret comparison.
	let diff = 0;
	for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ token.charCodeAt(i);
	return diff === 0;
}

/** The public pixel URL for a message. */
export function trackingPixelUrl(origin: string, mailboxId: string, messageId: string, token: string): string {
	return `${origin.replace(/\/+$/, "")}/t/${mailboxId}/${messageId}.${token}.gif`;
}

/** The image every branch of the public route returns. */
export function pixelResponse(init: { head?: boolean } = {}): Response {
	const headers = new Headers({
		"Content-Type": "image/gif",
		"Content-Length": String(PIXEL_GIF.byteLength),
		"Cache-Control": "private, no-store, max-age=0",
		"CDN-Cache-Control": "no-store",
		"Referrer-Policy": "no-referrer",
		// Overrides the app-wide same-origin default in security-headers.ts.
		"Cross-Origin-Resource-Policy": "cross-origin",
		"X-Content-Type-Options": "nosniff",
	});
	return new Response(init.head ? null : PIXEL_GIF, { status: 200, headers });
}
