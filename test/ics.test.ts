import { describe, expect, it } from "vitest";
import { dateKey } from "../shared/calendar";
import type { CalendarEvent } from "../shared/extensions";
import {
	buildCalendarFile,
	buildInviteReply,
	calendarEventFromInvite,
	isCalendarAttachment,
	MAX_OCCURRENCES,
	parseCalendarInvite,
	parseCalendarInvites,
	parseRecurrenceRule,
} from "../shared/ics";

const crlf = (lines: string[]) => `${lines.join("\r\n")}\r\n`;

describe("calendar invitations", () => {
	it("reads the first event, its organizer and its escaped text", () => {
		const invite = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"VERSION:2.0",
				"METHOD:REQUEST",
				"BEGIN:VEVENT",
				"UID:review-1@example.test",
				"SUMMARY:Design review",
				"DTSTART:20261210T150000Z",
				"DTEND:20261210T160000Z",
				"LOCATION:Meeting room 4",
				"ORGANIZER;CN=Priya:mailto:priya@example.test",
				"DESCRIPTION:Line one\\nLine two\\, with a comma",
				"SEQUENCE:2",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		);
		expect(invite).toMatchObject({
			uid: "review-1@example.test",
			method: "REQUEST",
			title: "Design review",
			allDay: false,
			location: "Meeting room 4",
			organizer: { name: "Priya", address: "priya@example.test" },
			description: "Line one\nLine two, with a comma",
			sequence: 2,
			status: null,
			recurring: false,
		});
		expect(invite!.start.toISOString()).toBe("2026-12-10T15:00:00.000Z");
		expect(invite!.end!.toISOString()).toBe("2026-12-10T16:00:00.000Z");
	});

	it("unfolds long lines and accepts a generic date-time", () => {
		const invite = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"SUMMARY:Design review for the",
				"  edge rollout",
				"DTSTART:20261210T153000",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		);
		expect(invite?.title).toBe("Design review for the edge rollout");
		expect(dateKey(invite!.start)).toBe("2026-12-10");
		expect(invite!.start.getHours()).toBe(15);
		expect(invite!.start.getMinutes()).toBe(30);
	});

	it("keeps an all-day date on the same calendar day", () => {
		const invite = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"UID:holiday@example.test",
				"SUMMARY:Company holiday",
				"DTSTART;VALUE=DATE:20261224",
				"DTEND;VALUE=DATE:20261225",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		expect(invite.allDay).toBe(true);
		expect(dateKey(invite.start)).toBe("2026-12-24");
		const event = calendarEventFromInvite(invite);
		expect(event).toMatchObject({ date: "2026-12-24", time: null, title: "Company holiday", uid: "holiday@example.test" });
	});

	it("converts a TZID wall-clock time to the reader's instant", () => {
		const invite = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"SUMMARY:New York morning",
				"DTSTART;TZID=America/New_York:20260701T100000",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		// July is daylight time in New York (UTC-4).
		expect(invite.start.toISOString()).toBe("2026-07-01T14:00:00.000Z");
	});

	it("bounds a hostile TZID and resolves only a short suffix", () => {
		const hostile = `${"deep/".repeat(2000)}America/New_York`;
		const invite = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"SUMMARY:Deep path",
				`DTSTART;TZID=${hostile}:20260701T100000`,
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		// Too long to resolve: it stays a floating time rather than parsing thousands of suffixes.
		expect(invite.startZone).toBeNull();

		const path = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"SUMMARY:Tzfile path",
				"DTSTART;TZID=/usr/share/zoneinfo/America/New_York:20260701T100000",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		expect(path.startZone).toBe("America/New_York");
		expect(path.start.toISOString()).toBe("2026-07-01T14:00:00.000Z");
	});

	it("keeps a quoted semicolon inside an organizer's name", () => {
		const invite = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"SUMMARY:Ops review",
				"DTSTART:20261210T150000Z",
				'ORGANIZER;CN="Doe; John":mailto:john@example.test',
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		expect(invite.organizer).toEqual({ name: "Doe; John", address: "john@example.test" });
	});

	it("uses DURATION when the file has no DTEND", () => {
		const invite = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"SUMMARY:Short call",
				"DTSTART:20261210T150000",
				"DURATION:PT1H30M",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		expect(invite.end).not.toBeNull();
		expect(invite.end!.getTime() - invite.start.getTime()).toBe(90 * 60 * 1000);
	});

	it("marks cancellations and recurring events", () => {
		const cancelled = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"METHOD:CANCEL",
				"BEGIN:VEVENT",
				"SUMMARY:Cancelled review",
				"STATUS:CANCELLED",
				"DTSTART:20261210T150000Z",
				"RRULE:FREQ=WEEKLY",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		expect(cancelled).toMatchObject({ method: "CANCEL", status: "CANCELLED", recurring: true });
	});

	it("ignores files with no event or no start", () => {
		expect(parseCalendarInvite("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n")).toBeNull();
		expect(
			parseCalendarInvite(crlf(["BEGIN:VCALENDAR", "BEGIN:VEVENT", "SUMMARY:No time", "END:VEVENT", "END:VCALENDAR"])),
		).toBeNull();
	});

	it("recognises calendar files by type or filename", () => {
		expect(isCalendarAttachment({ mimeType: "text/calendar", filename: "x" })).toBe(true);
		expect(isCalendarAttachment({ mimeType: "application/ics", filename: "x" })).toBe(true);
		expect(isCalendarAttachment({ mimeType: "application/octet-stream", filename: "meeting.ICS" })).toBe(true);
		expect(isCalendarAttachment({ mimeType: "text/plain", filename: "notes.txt" })).toBe(false);
	});

	it("writes an iCalendar reply that names the organizer and the response", () => {
		const invite = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"METHOD:REQUEST",
				"BEGIN:VEVENT",
				"UID:review-1@example.test",
				"SUMMARY:Design review",
				"DTSTART:20261210T150000Z",
				"DTEND:20261210T160000Z",
				"ORGANIZER;CN=Priya:mailto:priya@example.test",
				"SEQUENCE:2",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		const reply = buildInviteReply(invite, { name: "Alex", address: "alex@example.test" }, "accepted");
		expect(reply.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
		expect(reply).toContain("METHOD:REPLY\r\n");
		expect(reply).toContain("UID:review-1@example.test\r\n");
		expect(reply).toContain('ORGANIZER;CN="Priya":mailto:priya@example.test\r\n');
		expect(reply).toContain('ATTENDEE;PARTSTAT=ACCEPTED;CN="Alex":mailto:alex@example.test\r\n');
		expect(reply).toContain("DTSTART:20261210T150000Z\r\n");
		expect(reply).toContain("SEQUENCE:2\r\n");
		expect(reply.endsWith("END:VCALENDAR\r\n")).toBe(true);

		expect(buildInviteReply(invite, { name: "", address: "alex@example.test" }, "declined")).toContain("PARTSTAT=DECLINED");
	});

	it("writes an all-day reply without inventing a time", () => {
		const invite = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"UID:holiday@example.test",
				"SUMMARY:Company holiday",
				"DTSTART;VALUE=DATE:20261224",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		const reply = buildInviteReply(invite, { name: "Alex", address: "alex@example.test" }, "tentative");
		expect(reply).toContain("DTSTART;VALUE=DATE:20261224\r\n");
		expect(reply).not.toContain("DTSTART:20261224T");
	});
});

describe("calendar files with several events", () => {
	it("reads every VEVENT, not only the first", () => {
		const invites = parseCalendarInvites(
			crlf([
				"BEGIN:VCALENDAR",
				"METHOD:REQUEST",
				"BEGIN:VEVENT",
				"UID:one@example.test",
				"SUMMARY:First",
				"DTSTART:20261201T090000",
				"END:VEVENT",
				"BEGIN:VEVENT",
				"UID:two@example.test",
				"SUMMARY:Second",
				"DTSTART;VALUE=DATE:20261202",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		);
		expect(invites.map((invite) => invite.title)).toEqual(["First", "Second"]);
		expect(invites.map((invite) => invite.method)).toEqual(["REQUEST", "REQUEST"]);
	});

	it("expands a daily COUNT from its first occurrence", () => {
		const invite = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"SUMMARY:Daily stand-up",
				"DTSTART:20261201T090000",
				"RRULE:FREQ=DAILY;COUNT=3",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		expect(invite.recurrence).toMatchObject({ freq: "DAILY", interval: 1, count: 3 });
		expect(invite.occurrences.map((occurrence) => dateKey(occurrence.start))).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
		expect(invite.occurrences.every((occurrence) => occurrence.start.getHours() === 9)).toBe(true);
	});

	it("expands weekly BYDAY in date order", () => {
		const invite = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"SUMMARY:Office days",
				"DTSTART:20261207T090000",
				"RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		expect(invite.occurrences.map((occurrence) => dateKey(occurrence.start))).toEqual(["2026-12-07", "2026-12-09", "2026-12-14", "2026-12-16"]);
	});

	it("keeps a TZID series on its own wall clock across a DST change", () => {
		const invite = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"SUMMARY:New York morning",
				"DTSTART;TZID=America/New_York:20260307T090000",
				"RRULE:FREQ=DAILY;COUNT=3",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		// 09:00 is EST (UTC-5) on 7 March and EDT (UTC-4) from 8 March.
		expect(invite.occurrences.map((occurrence) => occurrence.start.toISOString())).toEqual([
			"2026-03-07T14:00:00.000Z",
			"2026-03-08T13:00:00.000Z",
			"2026-03-09T13:00:00.000Z",
		]);
	});

	it("expands a monthly rule and skips a day that month does not have", () => {
		const monthly = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"SUMMARY:Monthly review",
				"DTSTART:20260115T140000",
				"RRULE:FREQ=MONTHLY;COUNT=3",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		expect(monthly.occurrences.map((occurrence) => dateKey(occurrence.start))).toEqual(["2026-01-15", "2026-02-15", "2026-03-15"]);

		const endOfMonth = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"SUMMARY:Month end",
				"DTSTART:20260131T140000",
				"RRULE:FREQ=MONTHLY;COUNT=3",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		expect(endOfMonth.occurrences.map((occurrence) => dateKey(occurrence.start))).toEqual(["2026-01-31", "2026-03-31", "2026-05-31"]);
	});

	it("expands a yearly rule with an interval", () => {
		const invite = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"SUMMARY:Biennial",
				"DTSTART:20260101T120000",
				"RRULE:FREQ=YEARLY;INTERVAL=2;COUNT=3",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		expect(invite.occurrences.map((occurrence) => dateKey(occurrence.start))).toEqual(["2026-01-01", "2028-01-01", "2030-01-01"]);
	});

	it("stops at UNTIL, at COUNT and at the safe limit", () => {
		const until = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"SUMMARY:Until the third",
				"DTSTART:20261201T090000",
				"RRULE:FREQ=DAILY;UNTIL=20261203",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		expect(until.occurrences.map((occurrence) => dateKey(occurrence.start))).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);

		const capped = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"SUMMARY:Long series",
				"DTSTART:20261201T090000",
				"RRULE:FREQ=DAILY;COUNT=500",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		expect(capped.occurrences).toHaveLength(MAX_OCCURRENCES);
	});

	it("does not loop on a malformed rule", () => {
		const invite = parseCalendarInvite(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"SUMMARY:Broken rule",
				"DTSTART:20261201T090000",
				"RRULE:FREQ=DAILY;INTERVAL=0",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		)!;
		expect(parseRecurrenceRule("FREQ=FORTNIGHTLY")).toBeNull();
		expect(parseRecurrenceRule("FREQ=DAILY;BYDAY=XX")).toBeNull();
		expect(invite.recurring).toBe(true);
		expect(invite.recurrence).toBeNull();
		expect(invite.occurrences).toHaveLength(1);
	});

	it("marks a cancelled exception in the series as cancelled", () => {
		const invites = parseCalendarInvites(
			crlf([
				"BEGIN:VCALENDAR",
				"BEGIN:VEVENT",
				"UID:cadence@example.test",
				"SUMMARY:Cadence",
				"DTSTART:20261207T090000",
				"RRULE:FREQ=WEEKLY;COUNT=4",
				"END:VEVENT",
				"BEGIN:VEVENT",
				"UID:cadence@example.test",
				"RECURRENCE-ID:20261214T090000",
				"STATUS:CANCELLED",
				"SUMMARY:Cadence",
				"DTSTART:20261214T090000",
				"END:VEVENT",
				"END:VCALENDAR",
			]),
		);
		const master = invites[0]!;
		expect(master.occurrences.map((occurrence) => occurrence.cancelled)).toEqual([false, true, false, false]);
		expect(invites[1]).toMatchObject({ status: "CANCELLED" });
		expect(invites[1]!.recurrenceId?.toISOString()).toBe(master.occurrences[1]!.start.toISOString());
	});

	it("writes saved events to a calendar file that reads back", () => {
		const events: CalendarEvent[] = [
			{ id: "timed-1", date: "2026-12-01", time: "09:30", title: "Stand-up, daily", note: "Line one\nLine two", createdAt: Date.UTC(2026, 11, 1) },
			{ id: "all-day-1", date: "2026-12-24", time: null, title: "Holiday", note: "", createdAt: Date.UTC(2026, 11, 1), uid: "holiday@example.test" },
		];
		const file = buildCalendarFile(events);
		expect(file.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
		expect(file).toContain("DTSTART:20261201T093000\r\n");
		expect(file).toContain("DTSTART;VALUE=DATE:20261224\r\n");
		expect(file).toContain("SUMMARY:Stand-up\\, daily\r\n");
		expect(file).toContain("DESCRIPTION:Line one\\nLine two\r\n");

		const back = parseCalendarInvites(file);
		expect(back).toHaveLength(2);
		expect(back[0]).toMatchObject({ uid: "timed-1@cfw-mailbox", title: "Stand-up, daily", description: "Line one\nLine two" });
		expect(back[1]).toMatchObject({ uid: "holiday@example.test", title: "Holiday", allDay: true });
		expect(back.map((invite) => dateKey(invite.start))).toEqual(["2026-12-01", "2026-12-24"]);
	});
});
