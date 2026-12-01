/**
 * Delivery Status Notifications (bounces).
 *
 * A report is `multipart/report; report-type=delivery-status`. `postal-mime`
 * keeps the `message/delivery-status` part as an attachment and the human
 * readable explanation as the text part. This module turns the part into the
 * fields the mailbox records: which original message, which recipient, and the
 * SMTP status (`5.x` permanent, `4.x` temporary).
 */

import type { ParsedMessage } from "./parse";

export interface ReportedRecipient {
	recipient: string | null;
	/** An SMTP status such as `5.1.1` or `4.2.2`. */
	status: string;
	diagnostic: string | null;
	action: string | null;
}

export interface DeliveryReport {
	/** The Message-ID of the message that bounced, without angle brackets. */
	originalMessageId: string | null;
	recipients: ReportedRecipient[];
}

const decoder = new TextDecoder();

/** Reads a `Key: value` block, folding continuation lines (RFC 5322 unfolding). */
function fields(block: string): Map<string, string> {
	const map = new Map<string, string>();
	let current: string | null = null;
	for (const line of block.split(/\r?\n/)) {
		if (/^[ \t]/.test(line) && current) {
			map.set(current, `${map.get(current)} ${line.trim()}`);
			continue;
		}
		const colon = line.indexOf(":");
		if (colon <= 0) {
			current = null;
			continue;
		}
		current = line.slice(0, colon).trim().toLowerCase();
		map.set(current, line.slice(colon + 1).trim());
	}
	return map;
}

/** `rfc822; person@example.com` → `person@example.com` (also `utf-8;` and no prefix). */
function recipientOf(value: string | undefined): string | null {
	if (!value) return null;
	const address = value.includes(";") ? value.slice(value.indexOf(";") + 1) : value;
	return address.trim().replace(/^<|>$/g, "").toLowerCase() || null;
}

function messageIdOf(text: string): string | null {
	const line = /^Message-ID:\s*(.+)$/im.exec(text)?.[1] ?? /^Original-Message-ID:\s*(.+)$/im.exec(text)?.[1];
	if (!line) return null;
	const bracketed = /<([^<>\s]+)>/.exec(line)?.[1];
	return (bracketed ?? line.trim()).replace(/^<|>$/g, "");
}

/**
 * Extracts the report's original Message-ID and one status per recipient.
 * Returns null when the message is not a delivery report or names no statuses.
 */
export function parseDeliveryReport(parsed: ParsedMessage): DeliveryReport | null {
	if (!parsed.deliveryReport) return null;

	const statusPart = parsed.attachments.find((a) => a.mimeType.toLowerCase() === "message/delivery-status");
	if (!statusPart) return null;
	const text = decoder.decode(statusPart.content);

	const recipients: ReportedRecipient[] = [];
	let originalMessageId: string | null = null;
	for (const block of text.split(/\r?\n\r?\n+/)) {
		const field = fields(block);
		if (field.has("final-recipient") || field.has("status")) {
			const status = field.get("status")?.trim();
			if (!status || !/^[45]\./.test(status)) continue;
			recipients.push({
				recipient: recipientOf(field.get("final-recipient") ?? field.get("original-recipient")),
				status,
				diagnostic: field.get("diagnostic-code") ?? null,
				action: field.get("action") ?? null,
			});
		}
		if (!originalMessageId && field.has("original-message-id")) originalMessageId = messageIdOf(block);
	}

	// Some reporting agents only name the original in the returned message part.
	if (!originalMessageId) {
		const returned = parsed.attachments.find((a) => a.mimeType.toLowerCase() === "message/rfc822");
		if (returned) {
			originalMessageId = messageIdOf(decoder.decode(returned.content));
		}
	}
	if (!recipients.length) return null;
	return { originalMessageId, recipients };
}
