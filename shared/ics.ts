import { normalizeAddress } from "./address";
import { dateKey } from "./calendar";
import { CALENDAR_LIMITS, type CalendarEvent } from "./extensions";

/** One person on an invitation, as the calendar file names them. */
export interface InvitePerson {
	name: string;
	address: string;
}

/** How someone answers an invitation. */
export type InviteResponse = "accepted" | "tentative" | "declined";

/** What a message's text/calendar attachment says, once it has been read. */
export interface CalendarInvite {
	uid: string | null;
	method: string | null;
	title: string;
	start: Date;
	end: Date | null;
	allDay: boolean;
	location: string | null;
	organizer: InvitePerson | null;
	description: string | null;
	sequence: number | null;
	status: string | null;
	/** The file repeats; only this occurrence can be added to the calendar. */
	recurring: boolean;
}

interface Property {
	name: string;
	params: Record<string, string>;
	value: string;
}

/** RFC 5545 folds long lines at 75 octets; undo that before reading properties. */
function unfold(ics: string): string[] {
	return ics
		.replace(/^\uFEFF/, "")
		.replace(/\r\n/g, "\n")
		.replace(/\r/g, "\n")
		.replace(/\n[ \t]/g, "")
		.split("\n");
}

function parseProperty(line: string): Property | null {
	const colon = line.indexOf(":");
	if (colon < 1) return null;
	const head = line.slice(0, colon);
	const value = line.slice(colon + 1);
	// Semicolons inside a quoted parameter (CN="Doe; John") don't start a new one.
	const parts: string[] = [];
	let current = "";
	let quoted = false;
	for (const char of head) {
		if (char === '"') quoted = !quoted;
		if (char === ";" && !quoted) {
			parts.push(current);
			current = "";
		} else current += char;
	}
	parts.push(current);
	const name = parts[0]?.trim().toUpperCase();
	if (!name) return null;
	const params: Record<string, string> = {};
	for (const raw of parts.slice(1)) {
		const equals = raw.indexOf("=");
		if (equals < 1) continue;
		let value = raw.slice(equals + 1).trim();
		if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
		params[raw.slice(0, equals).trim().toUpperCase()] = value;
	}
	return { name, params, value };
}

/** Unescapes the text values iCalendar allows (`,` `;` `\` and newlines). */
function decodeText(value: string): string {
	return value.replace(/\\([\\;,nN])/g, (_match, char: string) => (char === "n" || char === "N" ? "\n" : char));
}

/** A timezone name from the file, accepting Tzfile paths some clients emit. */
function ianaZone(raw: string): string | null {
	const parts = raw.trim().replace(/^"|"$/g, "").split("/").filter(Boolean);
	for (let i = 0; i < parts.length; i++) {
		const candidate = parts.slice(i).join("/");
		try {
			new Intl.DateTimeFormat("en-US", { timeZone: candidate }).format();
			return candidate;
		} catch {
			// Not this suffix; try a shorter one.
		}
	}
	return null;
}

/** How far the zone's wall clock is ahead of UTC at this instant, in milliseconds. */
function zoneOffset(utcMs: number, zone: string): number | null {
	try {
		const parts = new Intl.DateTimeFormat("en-US", {
			timeZone: zone,
			hour12: false,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		}).formatToParts(new Date(utcMs));
		const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
		const hour = get("hour") === 24 ? 0 : get("hour");
		return Date.UTC(get("year"), get("month") - 1, get("day"), hour, get("minute"), get("second")) - utcMs;
	} catch {
		return null;
	}
}

/** A wall-clock time in `zone` as an absolute Date, or null when the zone is unknown. */
function zonedDate(year: number, month: number, day: number, hour: number, minute: number, second: number, zone: string): Date | null {
	const name = ianaZone(zone);
	if (!name) return null;
	const wall = Date.UTC(year, month - 1, day, hour, minute, second);
	let utc = wall;
	// Two passes settle the offset on either side of a daylight-saving change.
	for (let i = 0; i < 2; i++) {
		const offset = zoneOffset(utc, name);
		if (offset === null) return null;
		utc = wall - offset;
	}
	return new Date(utc);
}

interface ParsedDateTime {
	date: Date;
	allDay: boolean;
}

function parseDateTime(property: Property): ParsedDateTime | null {
	const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?)?(Z)?$/.exec(property.value.trim());
	if (!match) return null;
	const [, year, month, day, hour, minute, second, utc] = match;
	if (!hour) return { date: new Date(Number(year), Number(month) - 1, Number(day)), allDay: true };
	const time = [Number(hour), Number(minute ?? 0), Number(second ?? 0)] as const;
	if (utc) return { date: new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), ...time)), allDay: false };
	if (property.params.TZID) {
		const zoned = zonedDate(Number(year), Number(month), Number(day), ...time, property.params.TZID);
		if (zoned) return { date: zoned, allDay: false };
	}
	// Floating times are meant to sit on the reader's own wall clock.
	return { date: new Date(Number(year), Number(month) - 1, Number(day), ...time), allDay: false };
}

/** A duration like `PT1H30M` or `P2D`, added to a start time. */
function parseDuration(value: string): number | null {
	const match = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
	if (!match) return null;
	const weeks = Number(match[1] ?? 0);
	const days = Number(match[2] ?? 0);
	const hours = Number(match[3] ?? 0);
	const minutes = Number(match[4] ?? 0);
	const seconds = Number(match[5] ?? 0);
	const duration = ((weeks * 7 + days) * 24 * 60 * 60 + hours * 60 * 60 + minutes * 60 + seconds) * 1000;
	return duration > 0 ? duration : null;
}

function parsePerson(property: Property): InvitePerson | null {
	const address = normalizeAddress(property.value.replace(/^mailto:/i, "").trim());
	if (!address) return null;
	return { name: (property.params.CN ?? "").trim(), address };
}

/** Whether an attachment is an iCalendar file, even when its MIME type is generic. */
export function isCalendarAttachment(file: { mimeType: string; filename: string }): boolean {
	const mime = file.mimeType.toLowerCase();
	return mime === "text/calendar" || mime === "application/ics" || /\.ics$/i.test(file.filename);
}

/**
 * Reads the first event in a calendar file. Returns null when the file has no
 * event or no start time, because there is nothing useful to show or save.
 */
export function parseCalendarInvite(ics: string): CalendarInvite | null {
	let inEvent = false;
	let method: string | null = null;
	const properties: Property[] = [];
	for (const line of unfold(ics)) {
		if (!inEvent) {
			if (/^BEGIN:VEVENT$/i.test(line.trim())) {
				inEvent = true;
				continue;
			}
			const property = parseProperty(line);
			if (property?.name === "METHOD") method = property.value.trim().toUpperCase();
			continue;
		}
		if (/^END:VEVENT$/i.test(line.trim())) break;
		const property = parseProperty(line);
		if (property) properties.push(property);
	}
	if (!properties.length) return null;

	const first = (name: string) => properties.find((property) => property.name === name);
	const startProperty = first("DTSTART");
	if (!startProperty) return null;
	const start = parseDateTime(startProperty);
	if (!start) return null;

	const endProperty = first("DTEND");
	const end = endProperty ? parseDateTime(endProperty) : null;
	const duration = first("DURATION");
	const durationMs = duration ? parseDuration(duration.value) : null;
	const sequence = first("SEQUENCE")?.value.trim();

	return {
		uid: first("UID")?.value.trim() || null,
		method,
		title: decodeText(first("SUMMARY")?.value ?? "").trim() || "Calendar invitation",
		start: start.date,
		end: end?.date ?? (durationMs ? new Date(start.date.getTime() + durationMs) : null),
		allDay: start.allDay,
		location: first("LOCATION") ? decodeText(first("LOCATION")!.value).trim() || null : null,
		organizer: first("ORGANIZER") ? parsePerson(first("ORGANIZER")!) : null,
		description: first("DESCRIPTION") ? decodeText(first("DESCRIPTION")!.value).trim() || null : null,
		sequence: sequence && Number.isInteger(Number(sequence)) ? Number(sequence) : null,
		status: first("STATUS")?.value.trim().toUpperCase() ?? null,
		recurring: properties.some((property) => property.name === "RRULE"),
	};
}

const pad = (value: number) => String(value).padStart(2, "0");

/** The invitation as an event in the personal Calendar extension. */
export function calendarEventFromInvite(invite: CalendarInvite): CalendarEvent {
	const organizer = invite.organizer
		? invite.organizer.name
			? `${invite.organizer.name} <${invite.organizer.address}>`
			: invite.organizer.address
		: "";
	const note = [
		invite.location ? `Where: ${invite.location}` : "",
		organizer ? `Organizer: ${organizer}` : "",
		invite.description ?? "",
		invite.recurring ? "Recurring event; only this occurrence was added." : "",
	]
		.filter(Boolean)
		.join("\n");
	return {
		id: crypto.randomUUID(),
		date: dateKey(invite.start),
		time: invite.allDay ? null : `${pad(invite.start.getHours())}:${pad(invite.start.getMinutes())}`,
		title: (invite.title || "Calendar invitation").slice(0, CALENDAR_LIMITS.title),
		note: note.slice(0, CALENDAR_LIMITS.note),
		createdAt: Date.now(),
		...(invite.uid ? { uid: invite.uid.slice(0, 1000) } : {}),
	};
}

function escapeText(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

function escapeParam(value: string): string {
	return `"${value.replace(/["\\]/g, (char) => `\\${char}`)}"`;
}

/** RFC 5545 UTC timestamp: 20261210T150000Z. */
function icsTimestamp(date: Date): string {
	return (
		`${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
		`T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
	);
}

function icsDate(date: Date): string {
	return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

/** A METHOD:REPLY body answering an invitation, ready to attach as invite.ics. */
export function buildInviteReply(invite: CalendarInvite, self: InvitePerson, response: InviteResponse): string {
	const partstat = response === "accepted" ? "ACCEPTED" : response === "tentative" ? "TENTATIVE" : "DECLINED";
	const dateProperty = (name: "DTSTART" | "DTEND", date: Date) =>
		invite.allDay ? `${name};VALUE=DATE:${icsDate(date)}` : `${name}:${icsTimestamp(date)}`;
	const lines = [
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//cfw-mailbox//Calendar//EN",
		"METHOD:REPLY",
		"BEGIN:VEVENT",
		`UID:${escapeText(invite.uid ?? `${Date.now()}@cfw-mailbox`)}`,
		`DTSTAMP:${icsTimestamp(new Date())}`,
		`SUMMARY:${escapeText(invite.title)}`,
		dateProperty("DTSTART", invite.start),
		...(invite.end ? [dateProperty("DTEND", invite.end)] : []),
		...(invite.organizer
			? [`ORGANIZER${invite.organizer.name ? `;CN=${escapeParam(invite.organizer.name)}` : ""}:mailto:${invite.organizer.address}`]
			: []),
		`ATTENDEE;PARTSTAT=${partstat};CN=${escapeParam(self.name || self.address)}:mailto:${self.address}`,
		...(invite.sequence !== null ? [`SEQUENCE:${invite.sequence}`] : []),
		"END:VEVENT",
		"END:VCALENDAR",
	];
	return `${lines.join("\r\n")}\r\n`;
}
