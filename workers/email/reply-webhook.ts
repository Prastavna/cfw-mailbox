import { TEXT_LIMIT } from "../mailbox/keys";
import type { ParsedMessage } from "./parse";
import { htmlToText } from "./parse";

/**
 * An optional outbound webhook for mail sent to a plus-addressed recipient. When
 * REPLY_WEBHOOK_URL is set, each tagged message is POSTed there with its tag, so another
 * service can match the reply to whatever sent it. Deployments that don't need it leave
 * the variable unset; the message is still filed in the mailbox.
 */

/** Attachments above this are left out of the payload rather than making it huge. */
const ATTACHMENTS_MAX = 4_000_000;

/** How the Worker reaches the webhook. Tests replace `send`. */
export const webhookTransport = {
	send: (url: string, init: RequestInit): Promise<Response> => fetch(url, init),
};

function base64(bytes: Uint8Array | ArrayBuffer | string): string {
	const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : new Uint8Array(bytes);
	let out = "";
	for (let i = 0; i < data.length; i += 0x8000) {
		out += String.fromCharCode(...data.subarray(i, i + 0x8000));
	}
	return btoa(out);
}

/** The JSON posted for a tagged reply. */
export function replyPayload(parsed: ParsedMessage, fallbackId: string, tag: string): string {
	const files = parsed.attachments ?? [];
	const size = files.reduce((n, a) => n + a.size, 0);
	// The storage path already caps the text at TEXT_LIMIT; the webhook must not hand a
	// sender's multi-megabyte body to the operator's endpoint instead. The full message
	// stays in the mailbox and its raw copy.
	const text = parsed.text?.trim() || htmlToText(parsed.html ?? "");
	return JSON.stringify({
		tag,
		messageId: parsed.messageId || fallbackId,
		from: { email: parsed.from.address, name: parsed.from.name || null },
		to: parsed.to.map((a) => a.address).filter(Boolean),
		cc: parsed.cc.map((a) => a.address).filter(Boolean),
		subject: parsed.subject,
		text: text.slice(0, TEXT_LIMIT),
		textTruncated: text.length > TEXT_LIMIT,
		autoSubmitted: parsed.autoSubmitted,
		attachments:
			size <= ATTACHMENTS_MAX
				? files.map((a) => ({
						filename: a.filename || "attachment",
						type: a.mimeType || "application/octet-stream",
						content: base64(a.content),
					}))
				: [],
		attachmentsOmitted: size > ATTACHMENTS_MAX,
	});
}

/** Post the reply to the configured webhook. Never throws: the mailbox already has the email. */
export async function notifyReplyWebhook(env: Env, tag: string, parsed: ParsedMessage, fallbackId: string): Promise<void> {
	const url = env.REPLY_WEBHOOK_URL;
	if (!url) return;

	try {
		const headers: Record<string, string> = { "content-type": "application/json" };
		if (env.REPLY_WEBHOOK_SECRET) headers.authorization = `Bearer ${env.REPLY_WEBHOOK_SECRET}`;
		const body = replyPayload(parsed, fallbackId, tag);

		for (let attempt = 1; attempt <= 2; attempt++) {
			try {
				const response = await webhookTransport.send(url, {
					method: "POST",
					headers,
					body,
					signal: AbortSignal.timeout(10_000),
				});
				if (response.status < 500) return;
				console.warn(`Reply webhook failed: ${response.status}`);
			} catch (error) {
				console.error(`Reply webhook failed: ${(error as Error).message}`);
			}
		}
	} catch (error) {
		console.error(`Reply webhook failed: ${(error as Error).message}`);
	}
}
