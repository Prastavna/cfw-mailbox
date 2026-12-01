import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";
import { DELIVERY_EVENT_INFO, type DeliverySummary, type MessageDelivery } from "../../../shared/delivery";
import { apiFetch, queryKeys } from "~/lib/api";
import { deliveryChip } from "~/lib/delivery";
import { formatFullDate, formatRelativeShort } from "~/lib/format";
import { DeliveryChip } from "./DeliveryChip";

/**
 * A sent message's delivery timeline. Collapsed by default; the ledger is only
 * fetched when someone asks for it. Received mail never renders this.
 */
export function DeliveryPanel({ mailboxId, messageId, summary }: { mailboxId: string; messageId: string; summary: DeliverySummary }) {
	const [open, setOpen] = useState(false);
	const { data, isPending, isError } = useQuery({
		queryKey: queryKeys.delivery(mailboxId, messageId),
		queryFn: () => apiFetch<MessageDelivery>(`/mailboxes/${mailboxId}/messages/${messageId}/delivery`),
		enabled: open,
		staleTime: 15_000,
	});
	const chip = deliveryChip(summary.status, summary.opened, summary.clicked);

	return (
		<div className="mt-1">
			<button
				type="button"
				onClick={() => setOpen((value) => !value)}
				className="text-muted-foreground flex items-center gap-1 text-xs hover:text-foreground"
				aria-expanded={open}
				aria-label={chip ? `Delivery: ${chip.label}` : "Delivery"}
			>
				<DeliveryChip status={summary.status} opened={summary.opened} clicked={summary.clicked} />
				<span className="font-medium">Delivery</span>
				{chip && <span>· {chip.label}</span>}
				{open ? <ChevronUp className="size-3.5" aria-hidden /> : <ChevronDown className="size-3.5" aria-hidden />}
			</button>
			{open && (
				<div className="mt-2 max-w-xl rounded-md border bg-mail-surface p-3 text-xs shadow-sm">
					{isPending ? (
						<p className="text-muted-foreground">Loading delivery events…</p>
					) : isError ? (
						<p className="text-destructive">Couldn't load the delivery events.</p>
					) : !data?.events.length ? (
						<p className="text-muted-foreground">No delivery events recorded.</p>
					) : (
						<ol className="space-y-1.5">
							{data.events.map((event) => (
								<li key={event.id} className="flex flex-wrap items-baseline gap-x-2">
									<span className="font-medium">{DELIVERY_EVENT_INFO[event.type].label}</span>
									<time className="text-muted-foreground" dateTime={new Date(event.occurredAt).toISOString()} title={formatFullDate(event.occurredAt)}>
										{formatRelativeShort(event.occurredAt)}
									</time>
									{event.recipient && <span className="text-muted-foreground">{event.recipient}</span>}
									{event.url && (
										<a
											href={event.url}
											target="_blank"
											rel="noopener noreferrer"
											className="max-w-full truncate text-primary underline underline-offset-2"
										>
											{event.url}
										</a>
									)}
									{event.errorDetail && <span className="text-muted-foreground">{event.errorDetail}</span>}
								</li>
							))}
						</ol>
					)}
				</div>
			)}
		</div>
	);
}
