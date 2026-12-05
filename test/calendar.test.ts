import { exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { dateKey, fromDateKey, monthGrid } from "../shared/calendar";
import type { CalendarEvent, CalendarSettings } from "../shared/extensions";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const settings = (body: unknown) =>
	call("/api/extensions/calendar", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({
		status: r.status,
		body: (await r.json()) as CalendarSettings,
	}));

const event = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
	id: crypto.randomUUID(),
	date: "2026-12-01",
	time: null,
	title: "Dentist",
	note: "",
	createdAt: Date.now(),
	...over,
});

beforeEach(async () => {
	await settings({ enabled: false, sidebar: false, events: [] });
});

describe("calendar dates", () => {
	it("round-trips a local date without a timezone shift", () => {
		for (const key of ["2026-01-01", "2026-03-29", "2026-12-31", "2027-07-04"]) {
			expect(dateKey(fromDateKey(key))).toBe(key);
		}
	});

	it("builds six weeks from the Monday on or before the first", () => {
		const days = monthGrid(2026, 11); // December 2026, which starts on a Tuesday
		expect(days).toHaveLength(42);
		expect(dateKey(days[0]!)).toBe("2026-11-30");
		expect(dateKey(days[41]!)).toBe("2027-01-10");
		for (let i = 1; i < days.length; i++) {
			const previous = days[i - 1]!;
			const next = new Date(previous.getFullYear(), previous.getMonth(), previous.getDate() + 1);
			expect(dateKey(days[i]!)).toBe(dateKey(next));
		}
	});
});

describe("the calendar extension", () => {
	it("stores events and the sidebar choice, and keeps both when turned off", async () => {
		const saved = await settings({ enabled: true, sidebar: true, events: [event(), event({ date: "2026-12-02", time: "09:30", title: "Stand-up" })] });
		expect(saved.status).toBe(200);
		expect(saved.body.sidebar).toBe(true);
		expect(saved.body.events).toHaveLength(2);

		const off = await settings({ enabled: false });
		expect(off.body.enabled).toBe(false);
		expect(off.body.sidebar).toBe(true);
		expect(off.body.events).toHaveLength(2);

		const read = (await (await call("/api/extensions/calendar")).json()) as CalendarSettings;
		expect(read.sidebar).toBe(true);
		expect(read.events.map((e) => e.title)).toEqual(["Dentist", "Stand-up"]);
	});

	it("leaves the sidebar choice alone when only events change", async () => {
		await settings({ enabled: true, sidebar: true, events: [event()] });
		const saved = await settings({ events: [event({ title: "Later" })] });
		expect(saved.body.sidebar).toBe(true);
	});

	it("rejects a date that doesn't exist and an empty title", async () => {
		expect((await settings({ events: [event({ date: "2026-02-31" })] })).status).toBe(400);
		expect((await settings({ events: [event({ title: "   " })] })).status).toBe(400);
		expect((await settings({ events: [event({ time: "25:00" })] })).status).toBe(400);
	});

	it("replaces the whole list", async () => {
		await settings({ events: [event(), event()] });
		const replaced = await settings({ events: [event({ title: "Only one" })] });
		expect(replaced.body.events.map((e) => e.title)).toEqual(["Only one"]);
	});

	it("remembers the invitation a saved event came from", async () => {
		const saved = await settings({ events: [event({ uid: "review-1@example.test" })] });
		expect(saved.body.events[0]?.uid).toBe("review-1@example.test");
	});
});
