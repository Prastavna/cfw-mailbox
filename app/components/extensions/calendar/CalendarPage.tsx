import { CalendarDays, ChevronLeft, ChevronRight, Download, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import { dateKey, eventsOn, formatEventTime, fromDateKey, isSameDay, monthGrid } from "../../../../shared/calendar";
import { CALENDAR_LIMITS, type CalendarEvent } from "../../../../shared/extensions";
import { ConfirmDialog } from "~/components/mail/LabelDialog";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Skeleton } from "~/components/ui/skeleton";
import { apiFileUrl } from "~/lib/api";
import { useCalendar, useImportCalendar, useSaveCalendar } from "~/lib/extensions";
import type { MailboxContext } from "~/lib/mailbox-context";
import { cn } from "~/lib/utils";

/** A `?date=` value from the sidebar, when it's a real YYYY-MM-DD. */
function requestedDate(value: string | null): Date | null {
	if (!value) return null;
	const date = fromDateKey(value);
	return dateKey(date) === value ? date : null;
}

/** The sidebar page: a personal month, and the events in it. */
export function CalendarPage({ mailbox }: MailboxContext) {
	const { data, isPending, isError } = useCalendar();
	const save = useSaveCalendar();
	const importCalendar = useImportCalendar();
	const fileInput = useRef<HTMLInputElement>(null);
	const exportUrl = apiFileUrl("/extensions/calendar/export.ics");
	const [params] = useSearchParams();
	const dateParam = params.get("date");
	const now = new Date();
	const initial = requestedDate(dateParam);
	const [month, setMonth] = useState(() => new Date((initial ?? now).getFullYear(), (initial ?? now).getMonth(), 1));
	const [selected, setSelected] = useState(() => dateKey(initial ?? now));
	const [editing, setEditing] = useState<{ event?: CalendarEvent; date: string } | null>(null);
	const [deleting, setDeleting] = useState<CalendarEvent | null>(null);
	const events = data?.events ?? [];

	useEffect(() => {
		document.title = `Calendar - ${mailbox.address} - Mail`;
	}, [mailbox.address]);

	// The sidebar's mini calendar opens a date with ?date=; follow it, including while already here.
	useEffect(() => {
		const requested = requestedDate(dateParam);
		if (!requested) return;
		setMonth(new Date(requested.getFullYear(), requested.getMonth(), 1));
		setSelected(dateKey(requested));
	}, [dateParam]);

	const days = monthGrid(month.getFullYear(), month.getMonth());
	const weekdays = days.slice(0, 7).map((d) => d.toLocaleDateString(undefined, { weekday: "short" }));
	const selectedDate = fromDateKey(selected);
	const dayEvents = eventsOn(events, selected);

	const goToMonth = (delta: number) => {
		const next = new Date(month.getFullYear(), month.getMonth() + delta, 1);
		setMonth(next);
		setSelected(dateKey(next));
	};
	const goToToday = () => {
		const today = new Date();
		setMonth(new Date(today.getFullYear(), today.getMonth(), 1));
		setSelected(dateKey(today));
	};
	const selectDay = (day: Date) => {
		if (day.getMonth() !== month.getMonth() || day.getFullYear() !== month.getFullYear()) setMonth(new Date(day.getFullYear(), day.getMonth(), 1));
		setSelected(dateKey(day));
	};

	const store = async (next: CalendarEvent[]) => {
		try {
			await save.mutateAsync({ events: next });
		} catch (err) {
			toast.error((err as Error).message);
		}
	};
	const remove = async (event: CalendarEvent) => {
		await store(events.filter((e) => e.id !== event.id));
		toast("Event deleted.");
	};
	const runImport = async (file: File) => {
		try {
			await importCalendar.mutateAsync(file);
			toast("Calendar imported.");
		} catch (err) {
			toast.error(`Couldn't import the calendar: ${(err as Error).message}`);
		}
	};

	const monthLabel = month.toLocaleDateString(undefined, { month: "long", year: "numeric" });

	return (
		<div className="flex h-full flex-col">
			<div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
				<h1 className="mr-auto text-lg font-medium">{monthLabel}</h1>
				<Button variant="ghost" size="icon-sm" className="rounded-full" onClick={() => goToMonth(-1)} aria-label="Previous month">
					<ChevronLeft />
				</Button>
				<Button variant="outline" size="sm" className="rounded-full" onClick={goToToday}>
					Today
				</Button>
				<Button variant="ghost" size="icon-sm" className="rounded-full" onClick={() => goToMonth(1)} aria-label="Next month">
					<ChevronRight />
				</Button>
				<Button variant="outline" size="sm" className="rounded-full" onClick={() => fileInput.current?.click()} disabled={importCalendar.isPending}>
					<Upload aria-hidden /> {importCalendar.isPending ? "Importing…" : "Import"}
				</Button>
				<Button variant="outline" size="sm" className="rounded-full" asChild>
					<a href={exportUrl} download aria-label="Export calendar as an iCalendar file">
						<Download aria-hidden /> Export
					</a>
				</Button>
				<input
					ref={fileInput}
					type="file"
					accept=".ics,text/calendar"
					className="hidden"
					aria-label="iCalendar file to import"
					onChange={(e) => {
						const file = e.target.files?.[0];
						e.target.value = "";
						if (file) void runImport(file);
					}}
				/>
				<Button onClick={() => setEditing({ date: selected })} disabled={events.length >= CALENDAR_LIMITS.events}>
					<Plus aria-hidden /> New event
				</Button>
			</div>

			<div className="min-h-0 flex-1 overflow-y-auto p-4">
				{data && !data.enabled && (
					<p className="mb-3 rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
						Calendar is off. Turn it on from the extensions menu to keep events.
					</p>
				)}
				{isError ? (
					<p className="p-6 text-center text-sm text-destructive">Couldn't load your calendar.</p>
				) : (
					<div className="rounded-2xl border">
						<div className="grid grid-cols-7 border-b">
							{weekdays.map((day) => (
								<div key={day} className="px-2 py-1.5 text-center text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
									{day}
								</div>
							))}
						</div>
						{isPending ? (
							<Skeleton className="h-80 w-full rounded-b-2xl" />
						) : (
							<div className="grid grid-cols-7 gap-px bg-border">
								{days.map((day) => {
									const key = dateKey(day);
									const inMonth = day.getMonth() === month.getMonth();
									const isToday = isSameDay(day, now);
									const isSelected = key === selected;
									const list = eventsOn(events, key);
									return (
										<button
											key={key}
											type="button"
											onClick={() => selectDay(day)}
											aria-pressed={isSelected}
											aria-label={`${day.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}${list.length ? `, ${list.length} ${list.length === 1 ? "event" : "events"}` : ""}`}
											className={cn(
												"flex h-24 flex-col items-stretch gap-1 bg-mail-canvas p-1.5 text-left align-top hover:bg-mail-hover/60 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
												!inMonth && "text-muted-foreground/60",
												isSelected && "bg-mail-active/40 ring-2 ring-primary ring-inset",
											)}
										>
											<span className={cn("self-start rounded-full px-1.5 text-xs", isToday && "bg-primary font-semibold text-primary-foreground")}>{day.getDate()}</span>
											{list.slice(0, 2).map((e) => (
												<span key={e.id} className="w-full truncate rounded bg-teal-100 px-1 text-[11px] text-teal-900 dark:bg-teal-950 dark:text-teal-200">
													{e.time ? `${formatEventTime(e.time)} ` : ""}
													{e.title}
												</span>
											))}
											{list.length > 2 && <span className="px-1 text-[11px]">+{list.length - 2} more</span>}
										</button>
									);
								})}
							</div>
						)}
					</div>
				)}

				<section className="mt-4" aria-labelledby="calendar-day">
					<div className="mb-2 flex flex-wrap items-center gap-2">
						<h2 id="calendar-day" className="mr-auto text-sm font-medium">
							{selectedDate.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}
						</h2>
						<Button variant="outline" size="sm" className="rounded-full" onClick={() => setEditing({ date: selected })}>
							<Plus aria-hidden /> Add event
						</Button>
					</div>

					{dayEvents.length === 0 ? (
						<p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">No events on this day.</p>
					) : (
						<ul className="divide-y rounded-xl border">
							{dayEvents.map((event) => (
								<li key={event.id} className="flex items-start gap-3 px-3 py-2.5">
									<span className="mt-0.5 w-16 shrink-0 text-xs text-muted-foreground">{event.time ? formatEventTime(event.time) : "All day"}</span>
									<div className="min-w-0 flex-1">
										<p className="truncate text-sm font-medium">{event.title}</p>
										{event.note && <p className="text-xs whitespace-pre-wrap text-muted-foreground">{event.note}</p>}
									</div>
									<div className="flex shrink-0 items-center gap-1">
										<Button variant="ghost" size="icon-sm" className="rounded-full" onClick={() => setEditing({ event, date: event.date })} aria-label={`Edit ${event.title}`}>
											<Pencil className="size-4" />
										</Button>
										<Button variant="ghost" size="icon-sm" className="rounded-full" onClick={() => setDeleting(event)} aria-label={`Delete ${event.title}`}>
											<Trash2 className="size-4" />
										</Button>
									</div>
								</li>
							))}
						</ul>
					)}
					{events.length === 0 && !isPending && !isError && (
						<div className="mt-6 flex flex-col items-center gap-1 text-center">
							<CalendarDays className="size-8 text-muted-foreground" aria-hidden />
							<p className="text-sm font-medium">Nothing planned</p>
							<p className="max-w-sm text-sm text-muted-foreground">Pick a day and add an event. It's your own calendar: nothing is shared or sent.</p>
						</div>
					)}
				</section>
			</div>

			<Dialog open={!!editing} onOpenChange={(open) => !open && setEditing(null)}>
				<DialogContent className="sm:max-w-md">
					{editing && (
						<EventForm
							key={editing.event?.id ?? editing.date}
							event={editing.event}
							date={editing.date}
							onSave={async (event) => {
								await store(editing.event ? events.map((e) => (e.id === event.id ? event : e)) : [...events, event]);
								toast(editing.event ? "Event saved." : "Event added.");
								setEditing(null);
								const day = fromDateKey(event.date);
								setMonth(new Date(day.getFullYear(), day.getMonth(), 1));
								setSelected(event.date);
							}}
							onCancel={() => setEditing(null)}
						/>
					)}
				</DialogContent>
			</Dialog>

			<ConfirmDialog
				open={!!deleting}
				onOpenChange={(open) => !open && setDeleting(null)}
				title="Delete this event?"
				description={<>“{deleting?.title}” will be gone for good.</>}
				confirmLabel="Delete"
				onConfirm={() => deleting && void remove(deleting)}
			/>
		</div>
	);
}

function EventForm({ event, date, onSave, onCancel }: { event?: CalendarEvent; date: string; onSave: (event: CalendarEvent) => Promise<void>; onCancel: () => void }) {
	const [title, setTitle] = useState(event?.title ?? "");
	const [day, setDay] = useState(event?.date ?? date);
	const [time, setTime] = useState(event?.time ?? "");
	const [note, setNote] = useState(event?.note ?? "");
	const [saving, setSaving] = useState(false);

	const submit = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!title.trim() || !day || saving) return;
		setSaving(true);
		try {
			await onSave({
				id: event?.id ?? crypto.randomUUID(),
				date: day,
				time: time || null,
				title: title.trim(),
				note: note.trim(),
				createdAt: event?.createdAt ?? Date.now(),
			});
		} catch (err) {
			toast.error((err as Error).message);
			setSaving(false);
		}
	};

	return (
		<form onSubmit={submit} className="flex flex-col gap-4">
			<DialogHeader>
				<DialogTitle>{event ? "Edit event" : "New event"}</DialogTitle>
				<DialogDescription>Only you can see this calendar.</DialogDescription>
			</DialogHeader>

			<div className="flex flex-col gap-1.5">
				<Label htmlFor="event-title">Title</Label>
				<Input
					id="event-title"
					autoFocus
					value={title}
					onChange={(e) => setTitle(e.target.value)}
					maxLength={CALENDAR_LIMITS.title}
					placeholder="e.g. Call with Ann"
					required
				/>
			</div>

			<div className="grid grid-cols-2 gap-3">
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="event-date">Date</Label>
					<Input id="event-date" type="date" value={day} onChange={(e) => setDay(e.target.value)} required />
				</div>
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="event-time">Time (optional)</Label>
					<Input id="event-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
				</div>
			</div>

			<div className="flex flex-col gap-1.5">
				<Label htmlFor="event-note">Note</Label>
				<textarea
					id="event-note"
					value={note}
					onChange={(e) => setNote(e.target.value)}
					maxLength={CALENDAR_LIMITS.note}
					rows={2}
					placeholder="Anything to remember"
					className="min-h-16 w-full resize-y rounded-md border bg-transparent px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
				/>
			</div>

			<DialogFooter>
				<Button type="button" variant="ghost" onClick={onCancel}>
					Cancel
				</Button>
				<Button type="submit" disabled={!title.trim() || !day || saving}>
					{saving ? "Saving…" : event ? "Save" : "Add event"}
				</Button>
			</DialogFooter>
		</form>
	);
}
