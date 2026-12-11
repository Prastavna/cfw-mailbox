import { normalizeAddress } from "./address";
import { dateKey, fromDateKey } from "./calendar";
import { CALENDAR_LIMITS, type CalendarEvent } from "./extensions";

/** One person on an invitation, as the calendar file names them. */
export interface InvitePerson {
	name: string;
	address: string;
}

/** How someone answers an invitation. */
export type InviteResponse = "accepted" | "tentative" | "declined";

/** The repetition frequencies this app can expand. */
export type RecurrenceFrequency = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

/** A safe, bounded reading of an RRULE: unsupported parts are ignored. */
export interface RecurrenceRule {
	freq: RecurrenceFrequency;
	interval: number;
	count: number | null;
	until: Date | null;
	/** Two-letter weekday codes, Monday-first when expanded. Empty when the rule has none. */
	byDay: string[];
	raw: string;
}

/** One repetition of an event, in the reader's timezone. */
export interface CalendarOccurrence {
	start: Date;
	end: Date | null;
	allDay: boolean;
	/** A cancelled exception (STATUS:CANCELLED with this RECURRENCE-ID). */
	cancelled: boolean;
}

/** The most repetitions shown or expanded from one rule. */
export const MAX_OCCURRENCES = 20;
/** A calendar file larger than this is not parsed in the page's main thread. */
export const MAX_INVITE_BYTES = 512 * 1024;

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
	/** The raw repetition rule, when the event has one. */
	rrule: string | null;
	/** The parsed rule, unless it uses something this app cannot expand. */
	recurrence: RecurrenceRule | null;
	/** At most MAX_OCCURRENCES repetitions, starting with the first. */
	occurrences: CalendarOccurrence[];
	/** Set on an exception instance (RECURRENCE-ID), null on the series itself. */
	recurrenceId: Date | null;
	/** DTSTART was a UTC timestamp, so repetitions stay at the same UTC time. */
	startUtc: boolean;
	/** The event's own TZID, when the file names one, so repetitions stay on its wall clock. */
	startZone: string | null;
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

/** The longest TZID worth resolving; real zone names and Tzfile paths are far shorter. */
const MAX_TZID_LENGTH = 200;
/** Only the last few path segments can be a zone name, so do not walk a long path. */
const MAX_ZONE_PARTS = 6;
/** Bounds the memo, so untrusted files cannot grow it without limit. */
const MAX_ZONE_CACHE = 200;
const zoneCache = new Map<string, string | null>();
const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+\-]*(?:\/[A-Za-z0-9_+\-]+)*$/;

/** A timezone name from the file, accepting Tzfile paths some clients emit. */
function ianaZone(raw: string): string | null {
	const value = raw.trim().replace(/^"|"$/g, "");
	if (!value || value.length > MAX_TZID_LENGTH) return null;
	const cached = zoneCache.get(value);
	if (cached !== undefined) return cached;
	if (zoneCache.size >= MAX_ZONE_CACHE) zoneCache.clear();
	const parts = value.split("/").filter(Boolean);
	// Build each suffix once, from the back, so the work stays linear in the input.
	for (let i = Math.max(0, parts.length - MAX_ZONE_PARTS); i < parts.length; i++) {
		const candidate = parts.slice(i).join("/");
		if (!ZONE_NAME.test(candidate)) continue;
		try {
			new Intl.DateTimeFormat("en-US", { timeZone: candidate }).format();
			zoneCache.set(value, candidate);
			return candidate;
		} catch {
			// Not this suffix; try a shorter one.
		}
	}
	zoneCache.set(value, null);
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
	/** The value ended in Z. */
	utc: boolean;
	/** The TZID the value was written in, when it resolved to a real zone. */
	zone: string | null;
}

function parseDateTime(property: Property): ParsedDateTime | null {
	const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?)?(Z)?$/.exec(property.value.trim());
	if (!match) return null;
	const [, year, month, day, hour, minute, second, utc] = match;
	if (!hour) return { date: new Date(Number(year), Number(month) - 1, Number(day)), allDay: true, utc: false, zone: null };
	const time = [Number(hour), Number(minute ?? 0), Number(second ?? 0)] as const;
	if (utc) return { date: new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), ...time)), allDay: false, utc: true, zone: null };
	if (property.params.TZID) {
		const zone = ianaZone(property.params.TZID);
		const zoned = zone ? zonedDate(Number(year), Number(month), Number(day), ...time, zone) : null;
		if (zoned) return { date: zoned, allDay: false, utc: false, zone };
	}
	// Floating times are meant to sit on the reader's own wall clock.
	return { date: new Date(Number(year), Number(month) - 1, Number(day), ...time), allDay: false, utc: false, zone: null };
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

const DAY_INDEX: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const FREQUENCIES: ReadonlySet<string> = new Set(["DAILY", "WEEKLY", "MONTHLY", "YEARLY"]);

/** An UNTIL value: a date, or a UTC/floating timestamp. A date means the end of that day. */
function parseUntil(value: string): Date | null {
	const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
	if (!match) return null;
	const [, year, month, day, hour, minute, second, utc] = match;
	const y = Number(year);
	const mo = Number(month) - 1;
	const d = Number(day);
	if (!hour) return new Date(y, mo, d, 23, 59, 59, 999);
	const time = [Number(hour), Number(minute ?? 0), Number(second ?? 0)] as const;
	return utc ? new Date(Date.UTC(y, mo, d, ...time)) : new Date(y, mo, d, ...time);
}

/**
 * Reads an RRULE. Unknown parts (WKST and friends) are ignored so common rules
 * still work; a rule that cannot be bounded returns null instead of looping.
 */
export function parseRecurrenceRule(value: string): RecurrenceRule | null {
	const raw = value.trim();
	if (!raw) return null;
	let freq: RecurrenceFrequency | null = null;
	let interval = 1;
	let count: number | null = null;
	let until: Date | null = null;
	const byDay: string[] = [];
	for (const part of raw.split(";")) {
		const equals = part.indexOf("=");
		if (equals < 1) return null;
		const key = part.slice(0, equals).trim().toUpperCase();
		const text = part.slice(equals + 1).trim();
		if (!key || !text) return null;
		if (key === "FREQ") {
			if (!FREQUENCIES.has(text.toUpperCase())) return null;
			freq = text.toUpperCase() as RecurrenceFrequency;
		} else if (key === "INTERVAL") {
			if (!/^\d+$/.test(text)) return null;
			interval = Number(text);
			if (interval < 1 || interval > 1000) return null;
		} else if (key === "COUNT") {
			if (!/^\d+$/.test(text)) return null;
			count = Number(text);
			if (count < 1) return null;
		} else if (key === "UNTIL") {
			until = parseUntil(text);
			if (!until) return null;
		} else if (key === "BYDAY") {
			for (const day of text.toUpperCase().split(",")) {
				const code = day.trim().replace(/^[+-]?\d+/, "");
				if (DAY_INDEX[code] === undefined) return null;
				if (!byDay.includes(code)) byDay.push(code);
			}
			if (!byDay.length) return null;
		}
	}
	if (!freq) return null;
	return { freq, interval, count, until, byDay, raw };
}

interface CivilDate {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	second: number;
	millisecond: number;
	/** 0 is Sunday, as Date uses. */
	weekday: number;
}

/** A date's wall-clock fields in the event's own zone, so DST doesn't move the time. */
function civilParts(date: Date, base: OccurrenceBase): CivilDate {
	if (base.zone) {
		try {
			const parts = new Intl.DateTimeFormat("en-US", {
				timeZone: base.zone,
				hour12: false,
				weekday: "short",
				year: "numeric",
				month: "2-digit",
				day: "2-digit",
				hour: "2-digit",
				minute: "2-digit",
				second: "2-digit",
			}).formatToParts(date);
			const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
			const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
			const civil = {
				year: Number(get("year")),
				month: Number(get("month")) - 1,
				day: Number(get("day")),
				hour: Number(get("hour")) === 24 ? 0 : Number(get("hour")),
				minute: Number(get("minute")),
				second: Number(get("second")),
				millisecond: date.getMilliseconds(),
				weekday,
			};
			if (weekday >= 0 && Number.isFinite(civil.year) && Number.isFinite(civil.month) && Number.isFinite(civil.day)) return civil;
		} catch {
			// Not a usable zone after all: fall back to the reader's clock.
		}
	}
	const utc = base.utc === true;
	return {
		year: utc ? date.getUTCFullYear() : date.getFullYear(),
		month: utc ? date.getUTCMonth() : date.getMonth(),
		day: utc ? date.getUTCDate() : date.getDate(),
		hour: utc ? date.getUTCHours() : date.getHours(),
		minute: utc ? date.getUTCMinutes() : date.getMinutes(),
		second: utc ? date.getUTCSeconds() : date.getSeconds(),
		millisecond: utc ? date.getUTCMilliseconds() : date.getMilliseconds(),
		weekday: utc ? date.getUTCDay() : date.getDay(),
	};
}

function civilToDate(civil: CivilDate, base: OccurrenceBase): Date | null {
	if (base.zone) {
		const date = zonedDate(civil.year, civil.month + 1, civil.day, civil.hour, civil.minute, civil.second, base.zone);
		if (!date) return null;
		if (civil.millisecond) date.setMilliseconds(civil.millisecond);
		return date;
	}
	if (base.utc) return new Date(Date.UTC(civil.year, civil.month, civil.day, civil.hour, civil.minute, civil.second, civil.millisecond));
	return new Date(civil.year, civil.month, civil.day, civil.hour, civil.minute, civil.second, civil.millisecond);
}

/** The same wall-clock fields, `days` calendar days later. */
function civilAddDays(civil: CivilDate, days: number): CivilDate {
	const date = new Date(Date.UTC(civil.year, civil.month, civil.day + days));
	return { ...civil, year: date.getUTCFullYear(), month: date.getUTCMonth(), day: date.getUTCDate(), weekday: date.getUTCDay() };
}

interface OccurrenceBase {
	start: Date;
	end: Date | null;
	allDay: boolean;
	/** The start is a UTC timestamp. */
	utc?: boolean;
	/** The start is written in this zone. */
	zone?: string | null;
}

/**
 * Expands a rule from its first occurrence, at most `limit` times. Every loop
 * has a fixed bound, so a bad COUNT or an impossible monthly date cannot hang.
 */
export function expandRecurrence(
	base: OccurrenceBase,
	rule: RecurrenceRule,
	limit = MAX_OCCURRENCES,
	cancelled?: ReadonlySet<number>,
): CalendarOccurrence[] {
	const occurrences: CalendarOccurrence[] = [];
	if (limit <= 0) return occurrences;
	const startMs = base.start.getTime();
	const duration = base.end ? base.end.getTime() - startMs : null;
	const untilMs = rule.until?.getTime() ?? null;
	const maxIterations = Math.min(10_000, Math.max(500, limit * 200));
	const start = civilParts(base.start, base);
	const full = () => occurrences.length >= limit || (rule.count !== null && occurrences.length >= rule.count);
	const push = (civil: CivilDate): boolean => {
		if (full()) return false;
		const candidate = civilToDate(civil, base);
		if (!candidate) return false;
		const ms = candidate.getTime();
		if (!Number.isFinite(ms)) return false;
		if (untilMs !== null && ms > untilMs) return false;
		if (ms < startMs) return true;
		occurrences.push({
			start: candidate,
			end: duration === null ? null : new Date(ms + duration),
			allDay: base.allDay,
			cancelled: cancelled?.has(ms) ?? false,
		});
		return !full();
	};

	if (rule.freq === "WEEKLY" && rule.byDay.length) {
		// Monday-first offsets: Monday is 0, Sunday is 6.
		const days = [...new Set(rule.byDay.map((code) => ((DAY_INDEX[code] ?? 0) + 6) % 7))].sort((a, b) => a - b);
		let weekStart = civilAddDays(start, -((start.weekday + 6) % 7));
		for (let i = 0; i < maxIterations; i++) {
			let keepGoing = true;
			for (const day of days) {
				if (!push(civilAddDays(weekStart, day))) {
					keepGoing = false;
					break;
				}
			}
			if (!keepGoing) break;
			weekStart = civilAddDays(weekStart, 7 * rule.interval);
		}
		return occurrences;
	}

	if (rule.freq === "DAILY" || rule.freq === "WEEKLY") {
		const step = rule.freq === "DAILY" ? rule.interval : 7 * rule.interval;
		let cursor = start;
		for (let i = 0; i < maxIterations; i++) {
			if (!push(cursor)) break;
			cursor = civilAddDays(cursor, step);
		}
		return occurrences;
	}

	if (rule.freq === "MONTHLY") {
		let monthIndex = start.year * 12 + start.month;
		for (let i = 0; i < maxIterations; i++) {
			const year = Math.floor(monthIndex / 12);
			const month = monthIndex - year * 12;
			const check = new Date(Date.UTC(year, month, start.day));
			// The 31st skips February rather than sliding into March.
			if (check.getUTCMonth() === month && check.getUTCFullYear() === year) {
				if (!push({ ...start, year, month, weekday: check.getUTCDay() })) break;
			} else if (untilMs !== null) {
				const first = civilToDate({ ...start, year, month, day: 1 }, base);
				if (first && first.getTime() > untilMs) break;
			}
			monthIndex += rule.interval;
		}
		return occurrences;
	}

	for (let i = 0, year = start.year; i < maxIterations; i++, year += rule.interval) {
		const check = new Date(Date.UTC(year, start.month, start.day));
		if (check.getUTCMonth() === start.month && check.getUTCDate() === start.day) {
			if (!push({ ...start, year, weekday: check.getUTCDay() })) break;
		} else if (untilMs !== null) {
			const first = civilToDate({ ...start, year, day: 1 }, base);
			if (first && first.getTime() > untilMs) break;
		}
	}
	return occurrences;
}

/** One event block's properties, with the calendar's METHOD. */
function readEvents(ics: string): { method: string | null; events: Property[][] } {
	let method: string | null = null;
	let current: Property[] | null = null;
	const events: Property[][] = [];
	for (const line of unfold(ics)) {
		const trimmed = line.trim();
		if (/^BEGIN:VEVENT$/i.test(trimmed)) {
			current = [];
			continue;
		}
		if (/^END:VEVENT$/i.test(trimmed)) {
			if (current) events.push(current);
			current = null;
			continue;
		}
		const property = parseProperty(line);
		if (!property) continue;
		if (current) current.push(property);
		else if (property.name === "METHOD") method = property.value.trim().toUpperCase();
	}
	return { method, events };
}

function inviteFromProperties(properties: Property[], method: string | null): CalendarInvite | null {
	if (!properties.length) return null;
	const first = (name: string) => properties.find((property) => property.name === name);
	const recurrenceIdProperty = first("RECURRENCE-ID");
	const recurrenceId = recurrenceIdProperty ? parseDateTime(recurrenceIdProperty) : null;
	const startProperty = first("DTSTART");
	const start = startProperty ? parseDateTime(startProperty) : recurrenceId;
	if (!start) return null;

	const endProperty = first("DTEND");
	const end = endProperty ? parseDateTime(endProperty) : null;
	const duration = first("DURATION");
	const durationMs = duration ? parseDuration(duration.value) : null;
	const sequence = first("SEQUENCE")?.value.trim();
	const rruleProperty = first("RRULE");
	const rrule = rruleProperty?.value.trim() || null;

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
		recurring: !!rrule,
		rrule,
		recurrence: rrule ? parseRecurrenceRule(rrule) : null,
		occurrences: [],
		recurrenceId: recurrenceId?.date ?? null,
		startUtc: start.utc,
		startZone: start.zone,
	};
}

/**
 * Reads every event in a calendar file. A cancelled exception is folded into its
 * series as a cancelled occurrence; the master still lists all its repetitions.
 */
export function parseCalendarInvites(ics: string): CalendarInvite[] {
	const { method, events } = readEvents(ics);
	const invites = events.map((properties) => inviteFromProperties(properties, method)).filter((invite): invite is CalendarInvite => invite !== null);
	const cancellations = new Map<string, Set<number>>();
	for (const invite of invites) {
		if (!invite.uid || !invite.recurrenceId || invite.status !== "CANCELLED") continue;
		const set = cancellations.get(invite.uid) ?? new Set<number>();
		set.add(invite.recurrenceId.getTime());
		cancellations.set(invite.uid, set);
	}
	for (const invite of invites) {
		const base = { start: invite.start, end: invite.end, allDay: invite.allDay, utc: invite.startUtc, zone: invite.startZone };
		if (invite.recurrence && !invite.recurrenceId) {
			invite.occurrences = expandRecurrence(base, invite.recurrence, MAX_OCCURRENCES, invite.uid ? cancellations.get(invite.uid) : undefined);
		} else {
			invite.occurrences = [{ ...base, cancelled: invite.status === "CANCELLED" }];
		}
		if (invite.status === "CANCELLED") {
			for (const occurrence of invite.occurrences) occurrence.cancelled = true;
		}
	}
	return invites;
}

/**
 * Reads the first event in a calendar file. Returns null when the file has no
 * event or no start time, because there is nothing useful to show or save.
 */
export function parseCalendarInvite(ics: string): CalendarInvite | null {
	return parseCalendarInvites(ics)[0] ?? null;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** A stable UID for an invitation that carried none, so importing it twice merges. */
export function inviteUid(invite: CalendarInvite): string {
	if (invite.uid) return invite.uid.slice(0, 1000);
	let hash = 2166136261;
	for (const char of `${invite.title}|${invite.start.toISOString()}`) {
		hash ^= char.charCodeAt(0);
		hash = Math.imul(hash, 16777619);
	}
	return `generated-${(hash >>> 0).toString(16).padStart(8, "0")}@cfw-mailbox`;
}

/** The UID a saved event exports under; events without one get a stable value. */
export function calendarEventUid(event: CalendarEvent): string {
	const uid = event.uid?.trim();
	return uid ? uid : `${event.id}@cfw-mailbox`;
}

/** The invitation as an event in the personal Calendar extension. */
export function calendarEventFromInvite(invite: CalendarInvite, options: { id?: string; uid?: string } = {}): CalendarEvent {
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
	const uid = options.uid ?? invite.uid;
	return {
		id: options.id ?? crypto.randomUUID(),
		date: dateKey(invite.start),
		time: invite.allDay ? null : `${pad(invite.start.getHours())}:${pad(invite.start.getMinutes())}`,
		title: (invite.title || "Calendar invitation").slice(0, CALENDAR_LIMITS.title),
		note: note.slice(0, CALENDAR_LIMITS.note),
		createdAt: Date.now(),
		...(uid ? { uid: uid.slice(0, 1000) } : {}),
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

/** All of a user's saved events as one calendar file. */
export function buildCalendarFile(events: readonly CalendarEvent[]): string {
	const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//cfw-mailbox//Calendar//EN", "CALSCALE:GREGORIAN"];
	for (const event of events) {
		const day = icsDate(fromDateKey(event.date));
		const stamp = icsTimestamp(new Date(Number.isFinite(event.createdAt) ? event.createdAt : Date.now()));
		lines.push(
			"BEGIN:VEVENT",
			`UID:${escapeText(calendarEventUid(event))}`,
			`DTSTAMP:${stamp}`,
			event.time ? `DTSTART:${day}T${event.time.replace(":", "")}00` : `DTSTART;VALUE=DATE:${day}`,
			`SUMMARY:${escapeText(event.title)}`,
			...(event.note ? [`DESCRIPTION:${escapeText(event.note)}`] : []),
			"END:VEVENT",
		);
	}
	lines.push("END:VCALENDAR");
	return `${lines.join("\r\n")}\r\n`;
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
