import { Check, CheckCheck, Clock, Eye, Link2, TriangleAlert } from "lucide-react";
import type { DeliveryStatus } from "../../../shared/delivery";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import { deliveryChip, type DeliveryChipKind } from "~/lib/delivery";
import { cn } from "~/lib/utils";

const MARKS: Record<DeliveryChipKind, { icon: typeof Check; className: string }> = {
	queued: { icon: Clock, className: "text-muted-foreground" },
	sent: { icon: Check, className: "text-muted-foreground" },
	delivered: { icon: CheckCheck, className: "text-muted-foreground" },
	opened: { icon: Eye, className: "text-muted-foreground" },
	clicked: { icon: Link2, className: "text-muted-foreground" },
	warning: { icon: TriangleAlert, className: "text-amber-600 dark:text-amber-400" },
};

/**
 * The small delivery mark in the Sent list: clock, tick, double tick, eye, link
 * or warning. Its accessible name is the tooltip text, so screen readers get the
 * meaning without the icon.
 */
export function DeliveryChip({
	status,
	opened,
	clicked,
	className,
}: {
	status: DeliveryStatus | null;
	opened: boolean;
	clicked: boolean;
	className?: string;
}) {
	const info = deliveryChip(status, opened, clicked);
	if (!info) return null;
	const mark = MARKS[info.kind];
	const Icon = mark.icon;
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<span
					className={cn("inline-flex size-4 shrink-0 items-center justify-center", mark.className, className)}
					aria-label={info.label}
					role="img"
				>
					<Icon className="size-3.5" aria-hidden />
				</span>
			</TooltipTrigger>
			<TooltipContent>{info.label}</TooltipContent>
		</Tooltip>
	);
}
