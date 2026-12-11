/**
 * The delivery ledger's vocabulary, shared by the Worker and the browser.
 *
 * Every outbound message can have a stream of events: it was queued, handed to
 * the provider, delivered, bounced, opened, clicked… The mailbox stores them in
 * `delivery_events` and caches the collapsed lifecycle in `messages.delivery_status`.
 * Webhooks (a later task) read the same rows.
 */

export const DELIVERY_EVENT_TYPES = [
	"queued",
	"sent",
	"delivered",
	"soft_bounced",
	"bounced",
	"rejected",
	"failed",
	"complained",
	"opened",
	"clicked",
	"attachment_downloaded",
] as const;

export type DeliveryEventType = (typeof DELIVERY_EVENT_TYPES)[number];

/** Where an event came from. */
export const DELIVERY_SOURCES = ["send", "pixel", "redirect", "download", "dsn", "provider"] as const;
export type DeliverySource = (typeof DELIVERY_SOURCES)[number];

/** The lifecycle states a message can be in. Engagement never changes this. */
export type DeliveryStatus = Extract<DeliveryEventType, "queued" | "sent" | "delivered" | "soft_bounced" | "bounced" | "rejected" | "failed" | "complained">;

export const DELIVERY_STATUSES: readonly DeliveryStatus[] = [
	"queued",
	"sent",
	"delivered",
	"soft_bounced",
	"bounced",
	"rejected",
	"failed",
	"complained",
];

/** Events about what the reader did, not about whether the message arrived. */
export const ENGAGEMENT_EVENTS: readonly DeliveryEventType[] = ["opened", "clicked", "attachment_downloaded"];

/**
 * Outcomes that settle a message's status. `sent`, `queued` and `soft_bounced`
 * are not terminal: they describe an attempt that may still change.
 */
export const TERMINAL_STATUSES: readonly DeliveryStatus[] = ["delivered", "bounced", "rejected", "failed", "complained"];

export interface DeliveryEvent {
	id: string;
	/** The mailbox message this event belongs to (`messages.id`). */
	messageId: string;
	type: DeliveryEventType;
	source: DeliverySource;
	/** The recipient a bounce or delivery report names, when there is one. */
	recipient: string | null;
	/** The link a click opened. */
	url: string | null;
	/** A machine-readable reason (an Email Service code, or an SMTP status such as `5.1.1`). */
	errorCause: string | null;
	/** A human-readable reason, safe to show. */
	errorDetail: string | null;
	metadata: Record<string, unknown> | null;
	occurredAt: number;
}

/** The compact status shown in the Sent list and on a sent message. */
export interface DeliverySummary {
	status: DeliveryStatus | null;
	opened: boolean;
	clicked: boolean;
}

/** `GET /api/mailboxes/:id/messages/:messageId/delivery` */
export interface MessageDelivery extends DeliverySummary {
	/** Oldest first. */
	events: DeliveryEvent[];
}

export function isDeliveryStatus(type: DeliveryEventType): type is DeliveryStatus {
	return (DELIVERY_STATUSES as readonly string[]).includes(type);
}

export function isEngagement(type: DeliveryEventType): boolean {
	return ENGAGEMENT_EVENTS.includes(type);
}

export function isTerminal(status: DeliveryStatus | null): boolean {
	return status !== null && TERMINAL_STATUSES.includes(status);
}

/**
 * The collapsed lifecycle truth for a message.
 *
 * The newest **terminal** outcome wins; a late complaint therefore overrides an
 * earlier delivery, and a soft bounce or `sent` after delivery does not downgrade
 * it. Until something terminal happens, the newest lifecycle event (`queued`,
 * `sent`, `soft_bounced`) is the status. Starting a new send attempt clears the
 * cached status before recording its `queued` event (see `MailboxDO.sendDraft`).
 *
 * Events are ordered by `occurredAt`; equal timestamps keep the order given,
 * which is the ledger's insertion order. Engagement events are ignored.
 */
export function latestStatus(events: readonly Pick<DeliveryEvent, "type" | "occurredAt">[]): DeliveryStatus | null {
	let terminal: { type: DeliveryStatus; occurredAt: number } | null = null;
	let pending: { type: DeliveryStatus; occurredAt: number } | null = null;
	for (const event of events) {
		if (!isDeliveryStatus(event.type)) continue;
		const seen = { type: event.type, occurredAt: event.occurredAt };
		if (isTerminal(event.type)) {
			if (!terminal || event.occurredAt >= terminal.occurredAt) terminal = seen;
		} else if (!pending || event.occurredAt >= pending.occurredAt) {
			pending = seen;
		}
	}
	return terminal?.type ?? pending?.type ?? null;
}

/** The three fields every Sent row and message needs, from its events. */
export function deliverySummary(events: readonly Pick<DeliveryEvent, "type" | "occurredAt">[]): DeliverySummary {
	return {
		status: latestStatus(events),
		opened: events.some((e) => e.type === "opened"),
		clicked: events.some((e) => e.type === "clicked"),
	};
}

/** Wording for the timeline and the status chip's tooltip. */
export const DELIVERY_EVENT_INFO: Record<DeliveryEventType, { label: string; description: string }> = {
	queued: { label: "Queued", description: "Waiting in the Outbox for the undo-send window or its scheduled time." },
	sent: { label: "Sent", description: "Handed to Email Service for delivery." },
	delivered: { label: "Delivered", description: "The receiving server accepted the message." },
	soft_bounced: { label: "Temporary bounce", description: "The receiving server deferred the message; it may be retried." },
	bounced: { label: "Bounced", description: "The message could not be delivered." },
	rejected: { label: "Rejected", description: "The message was refused before delivery." },
	failed: { label: "Failed", description: "Sending failed after the last attempt." },
	complained: { label: "Marked as spam", description: "A recipient marked the message as spam." },
	opened: { label: "Opened", description: "An image in the message was fetched." },
	clicked: { label: "Link clicked", description: "Someone followed a tracked link in the message." },
	attachment_downloaded: { label: "Attachment downloaded", description: "Someone downloaded an attachment." },
};
