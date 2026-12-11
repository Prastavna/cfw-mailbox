import { useQuery } from "@tanstack/react-query";
import { CalendarClock, CalendarDays, CalendarPlus, MapPin, UserRound } from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import type { AttachmentInfo, MessageDetail } from "../../../shared/api";
import { dateKey } from "../../../shared/calendar";
import {
	calendarEventFromInvite,
	MAX_INVITE_BYTES,
	type CalendarInvite,
	type CalendarOccurrence,
	type InviteResponse,
	type RecurrenceRule,
	parseCalendarInvites,
} from "../../../shared/ics";
import { Button } from "~/components/ui/button";
import { attachmentUrl, previewAttachmentUrl } from "~/lib/api";
import { useCalendar, useExtensionReady, useSaveCalendar } from "~/lib/extensions";
import { cn } from "~/lib/utils";

/** "14:30" as the reader's clock. */
function clock(date: Date): string {
	return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** "Wed, Dec 10" in the reader's locale. */
function day(date: Date): string {
	return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

/** When the invitation happens, in the reader's own timezone. */
function formatWhen(invite: CalendarInvite): string {
	if (invite.allDay) return `${day(invite.start)} · All day`;
	if (!invite.end) return `${day(invite.start)} · ${clock(invite.start)}`;
	if (dateKey(invite.start) === dateKey(invite.end)) {
		return `${day(invite.start)} · ${clock(invite.start)} – ${clock(invite.end)}`;
	}
	return `${day(invite.start)} ${clock(invite.start)} – ${day(invite.end)} ${clock(invite.end)}`;
}

/** One repetition, as a short line. */
function formatOccurrence(occurrence: CalendarOccurrence): string {
	return occurrence.allDay ? day(occurrence.start) : `${day(occurrence.start)} · ${clock(occurrence.start)}`;
}

const DAY_NAMES: Record<string, string> = { SU: "Sun", MO: "Mon", TU: "Tue", WE: "Wed", TH: "Thu", FR: "Fri", SA: "Sat" };

/** A plain summary of a rule, e.g. "Every 2 weeks on Mon, Wed". */
function repeatSummary(rule: RecurrenceRule | null): string {
	if (!rule) return "Repeats on a schedule this app cannot expand";
	const unit = { DAILY: "day", WEEKLY: "week", MONTHLY: "month", YEARLY: "year" }[rule.freq];
	const every = rule.interval === 1 ? `Every ${unit}` : `Every ${rule.interval} ${unit}s`;
	const days = rule.byDay.map((code) => DAY_NAMES[code] ?? code).join(", ");
	return rule.freq === "WEEKLY" && days ? `${every} on ${days}` : every;
}

/** Whether an event already exists in the saved calendar. */
function isSaved(event: ReturnType<typeof calendarEventFromInvite>, saved: { uid?: string; title: string; date: string; time: string | null }[]): boolean {
	return saved.some((existing) => (event.uid ? existing.uid === event.uid : existing.title === event.title && existing.date === event.date && existing.time === event.time));
}

/**
 * The invitation carried by a message: its event, and one-click ways to save it
 * to the Calendar extension or answer it with an iCalendar reply.
 */
export function CalendarInviteCard({
	mailboxId,
	message,
	attachment,
	readOnly = false,
	onRsvp,
}: {
	mailboxId: string;
	message: MessageDetail;
	attachment: AttachmentInfo;
	readOnly?: boolean;
	onRsvp: (invite: CalendarInvite, response: InviteResponse) => void;
}) {
	const url =
		attachment.mimeType.toLowerCase() === "text/calendar"
			? previewAttachmentUrl(mailboxId, message.id, attachment.id)
			: attachmentUrl(mailboxId, message.id, attachment.id);
	const invites = useQuery({
		queryKey: ["calendar-invite", mailboxId, message.id, attachment.id],
		queryFn: async () => {
			if (attachment.size > MAX_INVITE_BYTES) throw new Error("This invitation is too large to open here.");
			const res = await fetch(url);
			if (!res.ok) throw new Error(`Couldn't read the invitation (${res.status}).`);
			const text = await res.text();
			// The size header can be wrong; check what arrived before parsing it synchronously.
			if (text.length > MAX_INVITE_BYTES) throw new Error("This invitation is too large to open here.");
			return parseCalendarInvites(text);
		},
		staleTime: Number.POSITIVE_INFINITY,
	});
	const ready = useExtensionReady("calendar");
	const calendar = useCalendar(ready);
	const save = useSaveCalendar();
	const data = invites.data?.[0] ?? null;
	const others = (invites.data ?? []).slice(1).filter((invite) => !invite.recurrenceId);
	const events = useMemo(
		() =>
			(invites.data ?? [])
				.filter((invite) => invite.status !== "CANCELLED" && invite.method !== "CANCEL" && !invite.recurrenceId)
				.map((invite) => calendarEventFromInvite(invite)),
		[invites.data],
	);
	const saved = calendar.data?.events ?? [];
	const missing = events.filter((event) => !isSaved(event, saved));
	const already = events.length > 0 && missing.length === 0;
	const canAdd = ready && !!calendar.data && !calendar.isError;
	const occurrences = data?.occurrences ?? [];

	if (invites.isError) return null;
	if (!data) return null;

	const cancelled = data.method === "CANCEL" || data.status === "CANCELLED";
	const next = occurrences.slice(1, 4);
	const firstEvent = events[0] ?? calendarEventFromInvite(data);

	const add = async () => {
		if (already || !missing.length) return;
		if (!calendar.data) {
			toast.error("Couldn't load your calendar. Try again.");
			return;
		}
		try {
			await save.mutateAsync({ events: [...calendar.data.events, ...missing] });
			toast(missing.length > 1 ? `Added ${missing.length} events to Calendar.` : "Added to Calendar.");
		} catch (err) {
			toast.error(`Couldn't add the event: ${(err as Error).message}`);
		}
	};

	return (
		<section aria-label="Calendar invitation" className="mt-4 rounded-xl border bg-mail-surface p-4 shadow-xs">
			<div className="flex flex-wrap items-start gap-3">
				<div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
					<CalendarDays className="size-5" aria-hidden />
				</div>
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
						<span>{others.length ? "Calendar invitation · several events" : "Calendar invitation"}</span>
						{cancelled && <span className="rounded-full bg-destructive/10 px-2 py-0.5 font-medium text-destructive">Cancelled</span>}
						{data.recurring && <span className="rounded-full bg-mail-hover px-2 py-0.5 font-medium">Repeats</span>}
					</div>
					<h3 className="mt-0.5 text-base font-medium">{data.title}</h3>
					<p className="mt-1 text-sm">
						{formatWhen(data)}
						{occurrences[0]?.cancelled && <span className="text-muted-foreground"> · Cancelled</span>}
					</p>
					{data.location && (
						<p className="mt-1 flex items-start gap-1.5 text-sm text-muted-foreground">
							<MapPin className="mt-0.5 size-4 shrink-0" aria-hidden />
							<span className="break-words">{data.location}</span>
						</p>
					)}
					{data.organizer && (
						<p className="mt-1 flex items-start gap-1.5 text-sm text-muted-foreground">
							<UserRound className="mt-0.5 size-4 shrink-0" aria-hidden />
							<span className="break-words">
								{data.organizer.name ? `${data.organizer.name} · ${data.organizer.address}` : data.organizer.address}
							</span>
						</p>
					)}
					{data.description && (
						<p className="mt-2 line-clamp-4 whitespace-pre-line text-sm text-muted-foreground">{data.description}</p>
					)}
					{data.recurring && (
						<div className="mt-2 rounded-lg border bg-muted/30 px-3 py-2">
							<p className="flex items-center gap-1.5 text-xs font-medium">
								<CalendarClock className="size-3.5 shrink-0" aria-hidden />
								{repeatSummary(data.recurrence)}
							</p>
							{next.length > 0 && (
								<ul className="mt-1 space-y-0.5 text-xs text-muted-foreground" aria-label="Next occurrences">
									{next.map((occurrence, index) => (
										<li key={occurrence.start.getTime()} className={cn(occurrence.cancelled && "line-through")}>
											<span className="sr-only">{index === 0 ? "Next: " : ""}</span>
											{formatOccurrence(occurrence)}
											{occurrence.cancelled && " (cancelled)"}
										</li>
									))}
								</ul>
							)}
							<p className="mt-1 text-xs text-muted-foreground">This calendar saves one occurrence; it does not store repeat rules.</p>
						</div>
					)}
					{others.length > 0 && (
						<div className="mt-2">
							<p className="text-xs font-medium text-muted-foreground">Also in this file</p>
							<ul className="mt-1 space-y-0.5 text-xs">
								{others.map((other, index) => (
									<li key={`${other.uid ?? "event"}-${index}`} className="flex flex-wrap gap-x-1.5">
										<span className="font-medium">{other.title}</span>
										<span className="text-muted-foreground">{formatWhen(other)}</span>
										{other.status === "CANCELLED" && <span className="text-destructive">Cancelled</span>}
									</li>
								))}
							</ul>
						</div>
					)}
				</div>
			</div>

			<div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
				<Button
					type="button"
					size="sm"
					variant={already ? "outline" : "default"}
					disabled={already || !canAdd || save.isPending || events.length === 0}
					onClick={() => void add()}
				>
					<CalendarPlus aria-hidden />
					{already ? "Added to Calendar" : "Add to Calendar"}
				</Button>
				{already && ready && (
					<Button type="button" size="sm" variant="ghost" asChild>
						<Link to={`/mail/${mailboxId}/ext/calendar?date=${firstEvent.date}`}>Open Calendar</Link>
					</Button>
				)}
				{!readOnly && !cancelled && (
					<>
						<Button type="button" size="sm" variant="outline" onClick={() => onRsvp(data, "accepted")}>
							Accept
						</Button>
						<Button type="button" size="sm" variant="outline" onClick={() => onRsvp(data, "tentative")}>
							Maybe
						</Button>
						<Button type="button" size="sm" variant="ghost" onClick={() => onRsvp(data, "declined")}>
							Decline
						</Button>
					</>
				)}
				{cancelled && <span className="text-xs text-muted-foreground">This invitation was cancelled.</span>}
				{!ready && <span className="text-xs text-muted-foreground">Turn on Calendar in the Extensions menu to save invitations.</span>}
				{ready && calendar.isError && <span className="text-xs text-destructive">Couldn't load your calendar.</span>}
			</div>
		</section>
	);
}
