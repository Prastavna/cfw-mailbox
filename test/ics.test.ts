import { describe, expect, it } from "vitest";
import { dateKey } from "../shared/calendar";
import {
	buildInviteReply,
	calendarEventFromInvite,
	isCalendarAttachment,
	parseCalendarInvite,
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
