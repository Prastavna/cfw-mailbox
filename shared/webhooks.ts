/**
 * Webhook endpoints and the events they receive, shared by the Worker and the UI.
 *
 * The mailbox keeps a short-lived log of events (`outbox_events`); the directory
 * holds the endpoints and one delivery row per attempt. See docs/architecture.md.
 */

export const WEBHOOK_EVENT_TYPES = [
	"message.received",
	"message.sent",
	"message.delivery_failed",
	"message.bounced",
	"message.opened",
	"message.clicked",
	"approval.requested",
] as const;

export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export const WEBHOOK_EVENT_INFO: Record<WebhookEventType, { label: string; description: string }> = {
	"message.received": { label: "Mail received", description: "A message was filed in the mailbox (including Spam)." },
	"message.sent": { label: "Mail sent", description: "A message was handed to Email Service." },
	"message.delivery_failed": { label: "Delivery failed", description: "A send was refused, or failed after its last retry." },
	"message.bounced": { label: "Bounced", description: "A delivery report says the message could not be delivered." },
	"message.opened": { label: "Opened", description: "The tracking pixel of a sent message was fetched." },
	"message.clicked": { label: "Link clicked", description: "Someone followed a tracked link in a sent message." },
	"approval.requested": { label: "Approval requested", description: "An API token's send is waiting for a person to approve it." },
};

/** The folder a message is in, as a single word for consumers. */
export const WEBHOOK_FOLDERS = ["inbox", "sent", "draft", "outbox", "spam", "trash", "screener", "archive"] as const;
export type WebhookFolder = (typeof WEBHOOK_FOLDERS)[number];

/** Extra facts a particular event carries. Never the message body. */
export interface WebhookEventDetail {
	/** A bounce or failure names the recipient it applies to. */
	recipient?: string;
	/** A human-readable reason (a provider error, or an SMTP status such as `5.1.1`). */
	reason?: string;
	/** The link that was followed. */
	url?: string;
	/** What Email Service called the sent message. */
	providerMessageId?: string;
	/** The held send an `approval.requested` event is about. */
	approvalId?: string;
	/** The token (or legacy MCP label) that asked to send. */
	requestedBy?: string;
}

/** The message a webhook event is about. */
export interface WebhookEventData {
	/** The mailbox message ID (`messages.id`, not the RFC 5322 Message-ID). */
	id: string;
	thread_id: string;
	from: string;
	from_name: string;
	/** Addresses only, in header order. */
	to: string[];
	cc: string[];
	subject: string;
	/** A short preview, never the whole body. */
	snippet: string;
	has_attachments: boolean;
	/** Every label ID on the message. */
	labels: string[];
	folder: WebhookFolder;
	spam: boolean;
	detail?: WebhookEventDetail;
}

/** The exact JSON body POSTed to an endpoint (and sent in the event stream). */
export interface WebhookEvent {
	/** Stable and unique; redelivering the same event reuses it. */
	id: string;
	type: WebhookEventType;
	created_at: number;
	/** The mailbox ID the event belongs to. */
	mailbox: string;
	data: WebhookEventData;
}

export type WebhookDeliveryStatus = "pending" | "success" | "failed";

/** One attempt-tracked delivery of one event to one endpoint. */
export interface WebhookDelivery {
	id: string;
	endpointId: string;
	eventId: string;
	type: WebhookEventType;
	status: WebhookDeliveryStatus;
	/** How many HTTP attempts have been made. */
	attempts: number;
	/** When the next attempt is due; null once the delivery is settled. */
	nextAttemptAt: number | null;
	responseStatus: number | null;
	error: string | null;
	createdAt: number;
	updatedAt: number;
}

/** The compact form shown in the endpoint list. */
export type WebhookDeliverySummary = Pick<
	WebhookDelivery,
	"id" | "eventId" | "type" | "status" | "attempts" | "responseStatus" | "updatedAt"
>;

/** An endpoint as the API returns it: never the signing secret. */
export interface WebhookEndpoint {
	id: string;
	name: string;
	url: string;
	events: WebhookEventType[];
	/** Empty means every mailbox. */
	mailboxIds: string[];
	enabled: boolean;
	createdAt: number;
	createdBy: string;
	/** Consecutive failed attempts across deliveries; reset by a success. */
	consecutiveFailures: number;
	failingSince: number | null;
	/** Set when the endpoint disabled itself after a long failure streak. */
	disabledAt: number | null;
	lastDelivery: WebhookDeliverySummary | null;
}

export interface CreateWebhookRequest {
	name: string;
	url: string;
	events: WebhookEventType[];
	mailboxIds?: string[];
	enabled?: boolean;
}

export interface UpdateWebhookRequest {
	name?: string;
	url?: string;
	events?: WebhookEventType[];
	mailboxIds?: string[];
	enabled?: boolean;
}

export interface CreateWebhookResponse {
	endpoint: WebhookEndpoint;
	/** Shown once, when the endpoint is created. */
	secret: string;
}

export interface RotateWebhookSecretResponse {
	/** Shown once; the previous secret stops verifying immediately. */
	secret: string;
}

/** `POST /api/webhooks/:id/test` — the outcome of one real attempt. */
export interface WebhookTestResult {
	ok: boolean;
	status: number | null;
	error: string | null;
	deliveryId: string;
}

export function isWebhookEventType(value: string): value is WebhookEventType {
	return (WEBHOOK_EVENT_TYPES as readonly string[]).includes(value);
}
