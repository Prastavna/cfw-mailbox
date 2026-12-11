import type { EmailAddress } from "../../shared/api";
import { isTrackableLink } from "../../extensions/tracking/click";
import { buildMime } from "./mime";

/** A draft ready to go out, as MailboxDO hands it over. Attachment bodies are still in R2. */
export interface OutgoingMessage {
	from: EmailAddress;
	/** Optional Reply-To, usually an alias's own identity. */
	replyTo?: EmailAddress | null;
	to: EmailAddress[];
	cc: EmailAddress[];
	bcc: EmailAddress[];
	subject: string;
	html: string;
	text: string;
	/** Message-IDs without angle brackets. */
	inReplyTo: string | null;
	references: string[];
	/** The public pixel URL, when this message should be tracked. */
	trackingUrl?: string | null;
	/**
	 * Rewrites each absolute http(s) link in the HTML part at send time, so a
	 * tracked message's clicks go through the redirect. Never applied to the
	 * stored draft, the Sent copy or the mbox export.
	 */
	linkWrapper?: (url: string) => Promise<string>;
	attachments: { filename: string; mimeType: string; disposition: "attachment" | "inline"; contentId: string | null; r2Key: string }[];
}

/** Indirection so tests can capture what would be sent. */
export const transport = {
	send: (env: Env, message: EmailMessageBuilder): Promise<EmailSendResult> => env.EMAIL.send(message),
};

/** Email Service rejects header values over 2048 bytes, so keep the newest references that fit. */
const MAX_HEADER_BYTES = 2000;

function addressField(a: EmailAddress): string | { name: string; email: string } {
	return a.name ? { name: a.name, email: a.address } : a.address;
}

/**
 * Adds the invisible pixel at the top of the body. Full documents get it just
 * after `<body>`, fragments before their first element. At the top (rather
 * than the end) it survives Gmail's clipping of long messages.
 */
export function withTrackingPixel(html: string, url: string): string {
	const safe = url.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
	const img = `<img src="${safe}" width="1" height="1" alt="" style="display:block;border:0" />`;
	const body = /<body[^>]*>/i.exec(html);
	if (!body) return img + html;
	const at = body.index + body[0].length;
	return html.slice(0, at) + img + html.slice(at);
}

/** A References header value: the newest IDs that fit. */
export function referencesHeader(ids: string[]): string | null {
	const kept: string[] = [];
	let bytes = 0;
	for (const id of [...ids].reverse()) {
		const token = `<${id}>`;
		if (bytes + token.length + 1 > MAX_HEADER_BYTES) break;
		kept.unshift(token);
		bytes += token.length + 1;
	}
	return kept.length ? kept.join(" ") : null;
}

/** An `<a href>` in one tag, with its original quoting kept so untouched links stay byte-identical. */
const TAG_HREF = /^(<a\b[^>]*?\bhref\s*=\s*)(["'])([^"']*)\2/i;

function escapeAttribute(value: string, quote: string): string {
	const escaped = value.replace(/&/g, "&amp;").replace(quote === '"' ? /"/g : /'/g, quote === '"' ? "&quot;" : "&#39;");
	return escaped;
}

/** The index of the `>` that ends the tag at `start`, ignoring `>` inside a quoted value. */
function tagEnd(html: string, start: number): number {
	let quote: string | null = null;
	for (let i = start; i < html.length; i++) {
		const ch = html[i];
		if (quote) {
			if (ch === quote) quote = null;
		} else if (ch === '"' || ch === "'") quote = ch;
		else if (ch === ">") return i;
	}
	return -1;
}

/** Finds the next anchor start; `\b` keeps `<abbr` and friends out. */
const ANCHOR_START = /<a\b/gi;

/**
 * Wraps every absolute http(s) link in an `<a href>` with `wrap`. Inline styles
 * and attributes are left as they are. `mailto:`, `#`, `javascript:` and our own
 * `/c/` and `/t/` links are not touched, and neither are relative links.
 *
 * The scan is linear: it finds each `<a` tag start, stops at that tag's `>`,
 * and only then runs the href expression over the bounded tag. A body full of
 * `<a` fragments without a closing `>` therefore costs one pass, not one per
 * fragment (which was quadratic and could burn a Durable Object's CPU).
 */
export async function withTrackedLinks(html: string, wrap: (url: string) => Promise<string>): Promise<string> {
	if (!html.includes("href")) return html;
	// Operate on the original string: lowercasing can change length for some
	// non-ASCII characters, which would misalign the indices.
	const finder = new RegExp(ANCHOR_START.source, "gi");
	let out = "";
	let last = 0;
	for (;;) {
		const found = finder.exec(html);
		if (!found) break;
		const start = found.index;
		const end = tagEnd(html, start);
		if (end < 0) break;
		const tag = html.slice(start, end + 1);
		const match = TAG_HREF.exec(tag);
		if (match) {
			const quote = match[2]!;
			// Browsers turn `&amp;` back into `&` before requesting the URL, so sign that form.
			const url = match[3]!.replace(/&amp;/gi, "&");
			if (isTrackableLink(url)) {
				const wrapped = await wrap(url);
				out += html.slice(last, start) + `${match[1]}${quote}${escapeAttribute(wrapped, quote)}${quote}` + tag.slice(match[0].length);
				last = end + 1;
			}
		}
		finder.lastIndex = end + 1;
	}
	return out + html.slice(last);
}

/** Turns a stored draft into the Email Service payload, loading attachment bodies from R2. */
export async function buildEmail(env: Env, msg: OutgoingMessage): Promise<EmailMessageBuilder> {
	const headers: Record<string, string> = {};
	if (msg.inReplyTo && msg.inReplyTo.length + 2 <= MAX_HEADER_BYTES) headers["In-Reply-To"] = `<${msg.inReplyTo}>`;
	const refs = referencesHeader(msg.references);
	if (refs) headers.References = refs;

	const attachments = await Promise.all(
		msg.attachments.map(async (a) => {
			const object = await env.BUCKET.get(a.r2Key);
			if (!object) throw new SendError("E_ATTACHMENT_MISSING", `Attachment "${a.filename}" is missing`, false);
			return {
				disposition: a.disposition,
				...(a.contentId ? { contentId: a.contentId } : {}),
				filename: a.filename,
				type: a.mimeType,
				content: await object.arrayBuffer(),
			};
		}),
	);

	let html = msg.html;
	if (msg.trackingUrl && html.trim()) html = withTrackingPixel(html, msg.trackingUrl);
	if (msg.linkWrapper && html.trim()) html = await withTrackedLinks(html, msg.linkWrapper);

	return {
		from: addressField(msg.from),
		...(msg.replyTo ? { replyTo: addressField(msg.replyTo) } : {}),
		...(msg.to.length ? { to: msg.to.map(addressField) } : {}),
		...(msg.cc.length ? { cc: msg.cc.map(addressField) } : {}),
		...(msg.bcc.length ? { bcc: msg.bcc.map(addressField) } : {}),
		subject: msg.subject,
		html,
		text: msg.text,
		...(Object.keys(headers).length ? { headers } : {}),
		...(attachments.length ? { attachments } : {}),
	} as EmailMessageBuilder;
}

/**
 * Builds the raw RFC 5322 message for a sent copy. Email Service does not hand
 * the original back, so this is the closest thing to "Show original". It is
 * best-effort: a failure never blocks the send.
 */
export async function buildRawMime(
	env: Env,
	msg: OutgoingMessage,
	options: { date: number; messageId: string | null },
): Promise<Uint8Array> {
	const attachments = await Promise.all(
		msg.attachments.map(async (a) => {
			const object = await env.BUCKET.get(a.r2Key);
			if (!object) throw new SendError("E_ATTACHMENT_MISSING", `Attachment "${a.filename}" is missing`, false);
			return {
				filename: a.filename,
				mimeType: a.mimeType,
				disposition: a.disposition,
				contentId: a.contentId,
				content: new Uint8Array(await object.arrayBuffer()),
			};
		}),
	);
	return buildMime({
		from: msg.from,
		to: msg.to,
		cc: msg.cc,
		bcc: msg.bcc,
		replyTo: msg.replyTo ? [msg.replyTo] : [],
		subject: msg.subject,
		date: options.date,
		messageId: options.messageId,
		inReplyTo: msg.inReplyTo,
		references: msg.references,
		text: msg.text,
		html: msg.html,
		attachments,
	});
}

export class SendError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly retryable: boolean,
	) {
		super(message);
		this.name = "SendError";
	}
}

/** Email Service error codes we can explain to the person sending. */
const MESSAGES: Record<string, [message: string, retryable: boolean]> = {
	E_SENDER_NOT_VERIFIED: ["This address isn't set up to send mail yet. Onboard its domain to Cloudflare Email Service.", false],
	E_SENDER_DOMAIN_NOT_AVAILABLE: ["This domain isn't set up to send mail yet. Onboard it to Cloudflare Email Service.", false],
	E_RECIPIENT_NOT_ALLOWED: ["A recipient isn't allowed. Until the domain is onboarded, mail can only go to verified addresses.", false],
	E_RECIPIENT_SUPPRESSED: ["A recipient is on the suppression list (an earlier message bounced or was marked as spam).", false],
	E_TOO_MANY_RECIPIENTS: ["Too many recipients: at most 50 across To, Cc and Bcc.", false],
	E_TOO_MANY_ATTACHMENTS: ["Too many attachments: at most 32.", false],
	E_CONTENT_TOO_LARGE: ["The message is too large: at most 25 MB including attachments.", false],
	E_ACCOUNT_SUSPENDED: ["Sending is suspended for this Cloudflare account.", false],
	E_DAILY_LIMIT_EXCEEDED: ["The daily sending limit has been reached. Try again tomorrow.", false],
	E_RATE_LIMIT_EXCEEDED: ["Sending too fast; will retry shortly.", true],
	E_DELIVERY_FAILED: ["Delivery failed.", true],
	E_INTERNAL_SERVER_ERROR: ["Email Service had an internal error.", true],
};

/** Normalises anything `send()` throws into a SendError with a readable message. */
export function describeSendError(err: unknown): SendError {
	if (err instanceof SendError) return err;
	const code = typeof (err as { code?: unknown })?.code === "string" ? (err as { code: string }).code : "E_UNKNOWN";
	const known = MESSAGES[code];
	if (known) return new SendError(code, known[0], known[1]);
	const detail = err instanceof Error ? err.message : String(err);
	// Validation and header errors are about the message itself; retrying won't help.
	const retryable = !/^E_(VALIDATION|FIELD|HEADER)/.test(code);
	return new SendError(code, `Couldn't send: ${detail}`, retryable);
}

/** Strips angle brackets from the ID Email Service returns, to match how inbound Message-IDs are stored. */
export function normalizeMessageId(id: string | undefined | null): string | null {
	const trimmed = id?.trim().replace(/^<|>$/g, "");
	return trimmed ? trimmed : null;
}
