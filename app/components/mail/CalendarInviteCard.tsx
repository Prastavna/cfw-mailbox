import { useQuery } from "@tanstack/react-query";
import { CalendarDays, CalendarPlus, MapPin, UserRound } from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import type { AttachmentInfo, MessageDetail } from "../../../shared/api";
import { dateKey } from "../../../shared/calendar";
import {
	calendarEventFromInvite,
	type CalendarInvite,
	type InviteResponse,
	parseCalendarInvite,
} from "../../../shared/ics";
import { Button } from "~/components/ui/button";
import { attachmentUrl, previewAttachmentUrl } from "~/lib/api";
import { useCalendar, useExtensionReady, useSaveCalendar } from "~/lib/extensions";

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
	const invite = useQuery({
		queryKey: ["calendar-invite", mailboxId, message.id, attachment.id],
		queryFn: async () => {
			const res = await fetch(url);
			if (!res.ok) throw new Error(`Couldn't read the invitation (${res.status}).`);
			return parseCalendarInvite(await res.text());
		},
		staleTime: Number.POSITIVE_INFINITY,
	});
	const ready = useExtensionReady("calendar");
	const calendar = useCalendar(ready);
	const save = useSaveCalendar();
	const data = invite.data;
	const event = useMemo(() => (data ? calendarEventFromInvite(data) : null), [data]);
	const canAdd = ready && !!calendar.data && !calendar.isError;
	const already = !!event && (calendar.data?.events ?? []).some((saved) => {
		if (event.uid) return saved.uid === event.uid;
		return saved.title === event.title && saved.date === event.date && saved.time === event.time;
	});

	if (invite.isError || data === null) return null;
	if (!data || !event) return null;

	const cancelled = data.method === "CANCEL" || data.status === "CANCELLED";

	const add = async () => {
		if (already) return;
		if (!calendar.data) {
			toast.error("Couldn't load your calendar. Try again.");
			return;
		}
		try {
			await save.mutateAsync({ events: [...calendar.data.events, event] });
			toast("Added to Calendar.");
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
						<span>Calendar invitation</span>
						{cancelled && <span className="rounded-full bg-destructive/10 px-2 py-0.5 font-medium text-destructive">Cancelled</span>}
						{data.recurring && <span className="rounded-full bg-mail-hover px-2 py-0.5 font-medium">Recurring</span>}
					</div>
					<h3 className="mt-0.5 text-base font-medium">{data.title}</h3>
					<p className="mt-1 text-sm">{formatWhen(data)}</p>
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
				</div>
			</div>

			<div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
				<Button
					type="button"
					size="sm"
					variant={already ? "outline" : "default"}
					disabled={already || !canAdd || save.isPending || cancelled}
					onClick={() => void add()}
				>
					<CalendarPlus aria-hidden />
					{already ? "Added to Calendar" : "Add to Calendar"}
				</Button>
				{already && ready && (
					<Button type="button" size="sm" variant="ghost" asChild>
						<Link to={`/mail/${mailboxId}/ext/calendar?date=${event.date}`}>Open Calendar</Link>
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
