import type { DeliveryEventType } from "../../shared/delivery";
import { getMailbox } from "../mailbox/MailboxDO";
import { getRegistry } from "../registry/RegistryDO";

/**
 * Cloudflare Email Service delivery events.
 *
 * The queue is configured by the operator: an event subscription on each
 * sending domain publishes `cf.email.sending.message.*` events to the
 * `cfw-mailbox-email-events` queue, and this Worker consumes them. The event
 * names only the provider's Message-ID, so the directory's `provider_messages`
 * map resolves it to the mailbox and internal message.
 */
export interface EmailServiceEventBody {
	type?: string;
	id?: string;
	payload?: {
		messageId?: string;
		recipient?: string;
		terminal?: boolean;
		delivery?: { status?: string; smtpStatusCode?: string };
		bounce?: { type?: string; message?: string; classification?: string; reason?: string };
		reason?: string;
		created_at?: string;
	};
	metadata?: { eventId?: string; eventTimestamp?: string; eventSchemaVersion?: number };
}

export interface ParsedEmailServiceEvent {
	providerMessageId: string;
	type: DeliveryEventType;
	recipient: string | null;
	errorCause: string | null;
	errorDetail: string | null;
	metadata: Record<string, unknown>;
	occurredAt: number;
	dedupeKey: string;
}

/** Strips the Cloudflare prefix and maps the event to the ledger vocabulary. */
function eventType(value: string, bounceType: string | undefined): DeliveryEventType | null {
	const name = value.toLowerCase().replace(/^cf\.email\.sending\./, "").replace(/^email\./, "");
	switch (name) {
		case "message.delivered":
			return "delivered";
		case "message.deferred":
			return "soft_bounced";
		case "message.bounced":
			return bounceType?.toLowerCase().includes("soft") ? "soft_bounced" : "bounced";
		case "message.failed":
			return "failed";
		case "message.rejected":
			return "rejected";
		case "message.complained":
			return "complained";
		default:
			return null;
	}
}

/** Reads one queue message body. Returns null for an event the ledger does not use. */
export function parseEmailServiceEvent(body: unknown): ParsedEmailServiceEvent | null {
	let value = body;
	if (typeof value === "string") {
		try {
			value = JSON.parse(value) as unknown;
		} catch {
			return null;
		}
	}
	if (!value || typeof value !== "object") return null;
	const event = value as EmailServiceEventBody;
	const payload = event.payload ?? {};
	const providerMessageId = payload.messageId?.replace(/^<|>$/g, "").trim();
	if (!providerMessageId) return null;
	const rawType = event.type ?? "";
	const type = eventType(rawType, payload.bounce?.type);
	if (!type) return null;
	const occurredAt = Date.parse(event.metadata?.eventTimestamp ?? payload.created_at ?? "") || Date.now();
	const errorCause = payload.delivery?.smtpStatusCode ?? payload.bounce?.type ?? payload.reason ?? null;
	const errorDetail = payload.bounce?.message ?? payload.bounce?.reason ?? payload.reason ?? payload.delivery?.status ?? null;
	const recipient = payload.recipient?.trim().toLowerCase() || null;
	const metadata: Record<string, unknown> = { providerType: rawType };
	if (payload.delivery?.status) metadata.deliveryStatus = payload.delivery.status;
	if (payload.bounce?.type) metadata.bounceType = payload.bounce.type;
	if (payload.bounce?.classification) metadata.bounceClassification = payload.bounce.classification;
	if (payload.terminal !== undefined) metadata.terminal = payload.terminal;
	return {
		providerMessageId,
		type,
		recipient,
		errorCause,
		errorDetail,
		metadata,
		occurredAt,
		dedupeKey:
			event.metadata?.eventId ??
			event.id ??
			`provider:${rawType}:${providerMessageId}:${recipient ?? ""}:${occurredAt}`,
	};
}

/**
 * Processes one Queue batch. A mapping that has not been written yet is retried;
 * the send path writes it before the `SENT` transaction, so this is rare.
 */
export async function handleEmailEventBatch(batch: MessageBatch<unknown>, env: Env): Promise<void> {
	const registry = getRegistry(env);
	for (const message of batch.messages) {
		try {
			const event = parseEmailServiceEvent(message.body);
			if (!event) {
				message.ack();
				continue;
			}
			const mapping = await registry.lookupProviderMessage(event.providerMessageId);
			if (!mapping) {
				if (message.attempts < 6) {
					message.retry();
				} else {
					console.warn("Delivery event for an unknown provider message", event.providerMessageId);
					message.ack();
				}
				continue;
			}
			await getMailbox(env, mapping.mailboxId).recordProviderEvent({
				messageId: mapping.messageId,
				type: event.type,
				recipient: event.recipient,
				errorCause: event.errorCause,
				errorDetail: event.errorDetail,
				metadata: event.metadata,
				occurredAt: event.occurredAt,
				dedupeKey: event.dedupeKey,
			});
			message.ack();
		} catch (err) {
			console.warn("Delivery event failed", String(err));
			if (message.attempts < 6) message.retry();
			else message.ack();
		}
	}
}
