import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { dateKey, eventsOn, formatEventTime, monthGrid } from "../../../../shared/calendar";
import { Button } from "~/components/ui/button";
import { useCalendar } from "~/lib/extensions";
import { cn } from "~/lib/utils";
import type { SidebarPanelProps } from "../registry";

const COLLAPSED_KEY = "cfw-mailbox:sidebar-calendar-collapsed";
/** Keep the sidebar panel short; the Calendar page has the whole day. */
const MAX_TODAY_EVENTS = 4;

/** A mini month and today's events at the bottom of the sidebar. Picking a date opens the Calendar page on it. */
export function SidebarCalendar({ mailboxId, collapsed, onNavigate }: SidebarPanelProps) {
	const { data } = useCalendar();
	const navigate = useNavigate();
	const now = new Date();
	const [month, setMonth] = useState(() => new Date(now.getFullYear(), now.getMonth(), 1));
	const [open, setOpen] = useState(true);

	// Read after mount: the app renders on the server first, where storage doesn't exist.
	useEffect(() => {
		try {
			if (localStorage.getItem(COLLAPSED_KEY) === "1") setOpen(false);
		} catch {
			// Storage unavailable; start expanded.
		}
	}, []);

	if (collapsed || !data?.enabled || !data.sidebar) return null;

	const days = monthGrid(month.getFullYear(), month.getMonth());
	const weekdays = days.slice(0, 7).map((day) => day.toLocaleDateString(undefined, { weekday: "narrow" }));
	const today = dateKey(now);
	const todayEvents = eventsOn(data.events, today);
	const counts = new Map<string, number>();
	for (const event of data.events) counts.set(event.date, (counts.get(event.date) ?? 0) + 1);
	const monthLabel = month.toLocaleDateString(undefined, { month: "long", year: "numeric" });

	const openDay = (key: string) => {
		onNavigate?.();
		navigate(`/mail/${mailboxId}/ext/calendar?date=${key}`);
	};
	const toggle = () => {
		setOpen((wasOpen) => {
			try {
				localStorage.setItem(COLLAPSED_KEY, wasOpen ? "1" : "0");
			} catch {
				// Not important.
			}
			return !wasOpen;
		});
	};

	return (
		<section aria-label="Calendar" className="text-sm">
			<div className="flex items-center">
				<Button variant="ghost" size="sm" onClick={toggle} aria-expanded={open} className="mr-auto h-7 gap-1 px-1.5 text-sm font-medium">
					<ChevronDown className={cn("size-4 transition-transform", !open && "-rotate-90")} aria-hidden />
					Calendar
				</Button>
				{open && (
					<div className="flex items-center">
						<Button variant="ghost" size="icon-sm" className="size-6 rounded-full" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} aria-label="Previous month">
							<ChevronLeft className="size-3.5" />
						</Button>
						<Button variant="ghost" size="icon-sm" className="size-6 rounded-full" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} aria-label="Next month">
							<ChevronRight className="size-3.5" />
						</Button>
					</div>
				)}
			</div>

			{open && (
				<>
					<p className="mt-1 px-1 text-xs font-medium text-muted-foreground">{monthLabel}</p>

					<div className="mt-1 grid grid-cols-7">
						{weekdays.map((day, i) => (
							<span key={i} className="py-0.5 text-center text-[10px] font-medium text-muted-foreground" aria-hidden>
								{day}
							</span>
						))}
						{days.map((day) => {
							const key = dateKey(day);
							const inMonth = day.getMonth() === month.getMonth();
							const isToday = key === today;
							const count = counts.get(key) ?? 0;
							return (
								<button
									key={key}
									type="button"
									onClick={() => openDay(key)}
									aria-label={`${day.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}${count ? `, ${count} ${count === 1 ? "event" : "events"}` : ""}`}
									className="relative flex h-7 items-center justify-center rounded-full outline-none hover:bg-mail-hover focus-visible:ring-2 focus-visible:ring-ring"
								>
									<span
										className={cn(
											"flex size-6 items-center justify-center rounded-full text-xs",
											!inMonth && "text-muted-foreground/60",
											isToday && "bg-primary font-semibold text-primary-foreground",
										)}
									>
										{day.getDate()}
									</span>
									{count > 0 && !isToday && (
										<span className="absolute bottom-0.5 left-1/2 size-1 -translate-x-1/2 rounded-full bg-teal-600 dark:bg-teal-400" aria-hidden />
									)}
								</button>
							);
						})}
					</div>

					<div className="mt-2 border-t pt-2">
						<p className="px-1 text-xs font-medium">Today</p>
						{todayEvents.length === 0 ? (
							<p className="mt-0.5 px-1 text-xs text-muted-foreground">Nothing today.</p>
						) : (
							<ul className="mt-0.5">
								{todayEvents.slice(0, MAX_TODAY_EVENTS).map((event) => (
									<li key={event.id}>
										<button
											type="button"
											onClick={() => openDay(event.date)}
											title={event.note || event.title}
											className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left text-xs hover:bg-mail-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
										>
											<span className="w-14 shrink-0 text-muted-foreground tabular-nums">{event.time ? formatEventTime(event.time) : "All day"}</span>
											<span className="min-w-0 flex-1 truncate">{event.title}</span>
										</button>
									</li>
								))}
							</ul>
						)}
						{todayEvents.length > MAX_TODAY_EVENTS && (
							<button type="button" onClick={() => openDay(today)} className="mt-0.5 rounded px-1 text-xs text-muted-foreground hover:text-foreground">
								+{todayEvents.length - MAX_TODAY_EVENTS} more
							</button>
						)}
					</div>
				</>
			)}
		</section>
	);
}
