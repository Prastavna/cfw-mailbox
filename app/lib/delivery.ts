import { DELIVERY_EVENT_INFO, type DeliveryStatus } from "../../shared/delivery";

/** Which compact mark the Sent list shows for a sent message. */
export type DeliveryChipKind = "queued" | "sent" | "delivered" | "opened" | "clicked" | "warning";

export interface DeliveryChipInfo {
	kind: DeliveryChipKind;
	label: string;
}

/**
 * A failure wins over engagement, engagement wins over the transport status.
 * The text is the chip's tooltip: short, and never claims more than the ledger knows.
 */
export function deliveryChip(status: DeliveryStatus | null, opened: boolean, clicked: boolean): DeliveryChipInfo | null {
	if (status === "bounced" || status === "complained" || status === "rejected" || status === "failed" || status === "soft_bounced") {
		return {
			kind: "warning",
			label: status === "soft_bounced" ? "Temporary bounce; it may be retried" : DELIVERY_EVENT_INFO[status].label,
		};
	}
	if (clicked) return { kind: "clicked", label: DELIVERY_EVENT_INFO.clicked.label };
	if (opened) return { kind: "opened", label: DELIVERY_EVENT_INFO.opened.label };
	if (status === "delivered") return { kind: "delivered", label: DELIVERY_EVENT_INFO.delivered.label };
	if (status === "sent") return { kind: "sent", label: DELIVERY_EVENT_INFO.sent.label };
	if (status === "queued") return { kind: "queued", label: "Sending…" };
	return null;
}
