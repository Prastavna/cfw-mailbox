import { Hono } from "hono";
import { z } from "zod";
import { dateKey, fromDateKey } from "../../shared/calendar";
import { CALENDAR_LIMITS, type CalendarEvent, type CalendarSettings, type CalendarSettingsUpdate } from "../../shared/extensions";
import {
	buildCalendarFile,
	type CalendarInvite,
	calendarEventFromInvite,
	calendarEventUid,
	inviteUid,
	parseCalendarInvites,
} from "../../shared/ics";
import { type AppEnv, parseBody } from "../../workers/api/common";
import { HttpError } from "../../workers/lib/http";
import { getRegistry } from "../../workers/registry/RegistryDO";

const EventBody = z.object({
	id: z.string().min(1).max(64),
	date: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/, "A date looks like 2026-12-01")
		// Rejects the 31st of February and friends.
		.refine((value) => dateKey(fromDateKey(value)) === value, "That isn't a real date"),
	time: z
		.string()
		.regex(/^([01]\d|2[0-3]):[0-5]\d$/, "A time looks like 14:30")
		.nullable()
		.default(null),
	title: z.string().trim().min(1, "Give the event a title").max(CALENDAR_LIMITS.title, `A title is at most ${CALENDAR_LIMITS.title} characters`),
	note: z.string().max(CALENDAR_LIMITS.note).default(""),
	createdAt: z.number().int().nonnegative().optional(),
	/** The source invitation's UID, so the same invite isn't saved twice. */
	uid: z.string().max(1000).optional(),
});

const SettingsBody = z.object({
	enabled: z.boolean().optional(),
	sidebar: z.boolean().optional(),
	events: z.array(EventBody).max(CALENDAR_LIMITS.events, `You can keep ${CALENDAR_LIMITS.events} events`).optional(),
});

const ImportBody = z.object({
	ics: z.string().min(1, "That file is empty").max(1_000_000, "That calendar file is too big"),
});

interface StoredCalendar {
	events: CalendarEvent[];
	sidebar?: boolean;
}

/** Each user's own calendar. It isn't shared with the mailbox; turning the extension off keeps it. */
export async function getCalendarSettings(env: Env, email: string): Promise<CalendarSettings> {
	const row = await getRegistry(env).getUserExtension(email, "calendar");
	if (!row) return { enabled: false, sidebar: false, events: [] };
	let stored: Partial<StoredCalendar> = {};
	try {
		stored = JSON.parse(row.settings) as Partial<StoredCalendar>;
	} catch {
		// A row from an older version, or a corrupted one: start clean.
	}
	return { enabled: row.enabled, sidebar: stored.sidebar ?? false, events: stored.events ?? [] };
}

export async function saveCalendarSettings(env: Env, email: string, update: CalendarSettingsUpdate): Promise<CalendarSettings> {
	const current = await getCalendarSettings(env, email);
	const events = (update.events ?? current.events).map((e) => ({ ...e, createdAt: e.createdAt ?? Date.now() }));
	const sidebar = update.sidebar ?? current.sidebar;
	const settings = JSON.stringify({ events, sidebar } satisfies StoredCalendar);
	if (settings.length > CALENDAR_LIMITS.bytes) throw new HttpError(413, "Your calendar has outgrown its space. Remove an event or shorten a note.");
	const enabled = update.enabled ?? current.enabled;
	await getRegistry(env).saveUserExtension(email, "calendar", { enabled, settings, secret: null });
	return { enabled, sidebar, events };
}

/**
 * Adds imported events to a calendar, replacing an event with the same UID and
 * stopping at the calendar's limit. A recurring invitation keeps its first
 * occurrence only; the calendar model has no place for a repeat rule.
 */
export function mergeCalendarEvents(existing: readonly CalendarEvent[], invites: readonly CalendarInvite[]): CalendarEvent[] {
	const events = [...existing];
	const indexes = new Map(events.map((event, index) => [calendarEventUid(event), index]));
	for (const invite of invites) {
		if (invite.method === "CANCEL" || invite.status === "CANCELLED" || invite.recurrenceId) continue;
		const uid = inviteUid(invite);
		const event = calendarEventFromInvite(invite, { uid });
		const index = indexes.get(uid);
		if (index !== undefined) {
			events[index] = { ...event, id: events[index]!.id, createdAt: events[index]!.createdAt };
		} else if (events.length < CALENDAR_LIMITS.events) {
			indexes.set(uid, events.length);
			events.push(event);
		}
	}
	return events;
}

export const calendarRoutes = new Hono<AppEnv>();

calendarRoutes.get("/", async (c) => c.json<CalendarSettings>(await getCalendarSettings(c.env, c.get("identity").email)));

calendarRoutes.put("/", async (c) => {
	const update = await parseBody(c.req.raw, SettingsBody);
	// Clients stamp an event when they create it; older clients get the current time.
	const events = update.events?.map((e) => ({ ...e, createdAt: e.createdAt ?? Date.now() }));
	return c.json<CalendarSettings>(await saveCalendarSettings(c.env, c.get("identity").email, { ...update, events }));
});

calendarRoutes.get("/export.ics", async (c) => {
	const calendar = await getCalendarSettings(c.env, c.get("identity").email);
	return c.body(buildCalendarFile(calendar.events), 200, {
		"Content-Type": "text/calendar; charset=utf-8",
		"Content-Disposition": 'attachment; filename="calendar.ics"',
		"Cache-Control": "no-store",
	});
});

calendarRoutes.post("/import.ics", async (c) => {
	const { ics } = await parseBody(c.req.raw, ImportBody);
	const email = c.get("identity").email;
	const invites = parseCalendarInvites(ics);
	if (!invites.length) throw new HttpError(400, "That file has no calendar events");
	const current = await getCalendarSettings(c.env, email);
	return c.json<CalendarSettings>(await saveCalendarSettings(c.env, email, { events: mergeCalendarEvents(current.events, invites) }));
});
