import type { CalendarEvent } from "./extensions";

/** A local calendar day as YYYY-MM-DD. Local on purpose: an event is on the wall date you picked. */
export function dateKey(date: Date): string {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function fromDateKey(key: string): Date {
	const [year, month, day] = key.split("-").map(Number);
	return new Date(year!, month! - 1, day!);
}

/** Six weeks of days, Monday first, covering the given month (0-based). */
export function monthGrid(year: number, month: number): Date[] {
	const offset = (new Date(year, month, 1).getDay() + 6) % 7;
	const start = new Date(year, month, 1 - offset);
	return Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
}

/** Same day, same month, same year. */
export function isSameDay(a: Date, b: Date): boolean {
	return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "14:30" as the reader's clock: "2:30 PM". */
export function formatEventTime(time: string): string {
	const [hours, minutes] = time.split(":").map(Number);
	return new Date(2000, 0, 1, hours, minutes).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** All-day events first, then by time, then by title. */
export function compareEvents(a: CalendarEvent, b: CalendarEvent): number {
	if (a.time !== b.time) {
		if (a.time === null) return -1;
		if (b.time === null) return 1;
		return a.time.localeCompare(b.time);
	}
	return a.title.localeCompare(b.title);
}

/** A day's events, in display order. */
export function eventsOn(events: CalendarEvent[], key: string): CalendarEvent[] {
	return events.filter((e) => e.date === key).sort(compareEvents);
}
