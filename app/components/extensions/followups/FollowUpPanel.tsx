import { AlarmClock, X } from "lucide-react";
import { useState } from "react";
import { FOLLOW_UP_DAYS } from "../../../../shared/extensions";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import type { ComposerPanelProps } from "../registry";
import { pendingDays, setPendingDays } from "./pending";

const DAY_MS = 24 * 60 * 60 * 1000;

const label = (days: number, now: number) => new Date(now + days * DAY_MS).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

/**
 * "Follow up" in the composer: pick how long to wait for a reply. The reminder is
 * stored when the message is actually sent (see pending.ts).
 */
export function FollowUpPanel({ composerId, onClose }: ComposerPanelProps) {
	const [days, setDays] = useState(() => pendingDays(composerId));
	const [now] = useState(() => Date.now());

	const choose = (next: number | null) => {
		setDays(next);
		setPendingDays(composerId, next);
		onClose();
	};

	return (
		<div
			className="mx-3 mb-2 rounded-xl border border-blue-200 bg-blue-50/60 p-2 text-sm dark:border-blue-900 dark:bg-blue-950/30"
			role="group"
			aria-label="Follow up"
			onKeyDown={(e) => {
				if (e.key === "Escape") {
					e.preventDefault();
					e.stopPropagation();
					onClose();
				}
			}}
		>
			<div className="flex items-center gap-2 px-1 pb-1.5 text-xs font-medium text-blue-800 dark:text-blue-300">
				<AlarmClock className="size-3.5" aria-hidden />
				<span className="flex-1">Follow up if there's no reply</span>
				<button type="button" className="rounded-full p-0.5 hover:bg-foreground/10" onClick={onClose} aria-label="Close follow-up">
					<X className="size-3.5" />
				</button>
			</div>

			<div className="flex flex-wrap gap-1 px-1 pb-1">
				{FOLLOW_UP_DAYS.map((d) => (
					<Button
						key={d}
						type="button"
						variant="outline"
						size="xs"
						className={cn("rounded-full bg-background", days === d && "border-blue-400 bg-blue-100 dark:bg-blue-900")}
						aria-pressed={days === d}
						onClick={() => choose(days === d ? null : d)}
					>
						In {d} days
					</Button>
				))}
				{days !== null && (
					<Button type="button" variant="ghost" size="xs" className="rounded-full" onClick={() => choose(null)}>
						Turn off
					</Button>
				)}
			</div>

			<p className="px-1 pt-1 text-[11px] text-muted-foreground">
				{days === null
					? "The reminder is saved when you send. A reply cancels it."
					: `You'll be reminded on ${label(days, now)} unless someone replies first.`}
			</p>
		</div>
	);
}
