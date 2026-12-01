import { expect, openMailbox, sidebar, test, toast } from "./fixtures";

// Calendar belongs to the single dev user, so these tests share it and run in order.
test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ request }) => {
	await request.put("/api/extensions/calendar", { data: { enabled: false, sidebar: false, events: [] } });
});

test.afterAll(async ({ request }) => {
	await request.put("/api/extensions/calendar", { data: { enabled: false, sidebar: false, events: [] } });
});

test("enable Calendar and add an event to today", async ({ page, mailbox }) => {
	await openMailbox(page, mailbox);
	await page.getByRole("button", { name: "Extensions" }).click();
	await page.getByRole("button", { name: /Calendar/ }).click();

	const settings = page.getByRole("dialog", { name: "Calendar" });
	await settings.getByRole("switch", { name: "Turn on Calendar" }).click();
	await settings.getByRole("button", { name: "Save" }).click();
	await expect(toast(page, "Calendar is on.")).toBeVisible();
	// The mini calendar is opt-in; the Calendar page is not.
	await expect(sidebar(page).getByRole("region", { name: "Calendar" })).toBeHidden();

	await sidebar(page).getByRole("link", { name: "Calendar" }).click();
	await page.getByRole("button", { name: "New event" }).click();

	const dialog = page.getByRole("dialog", { name: "New event" });
	await dialog.getByLabel("Title").fill("Dentist");
	await dialog.getByLabel("Time (optional)").fill("09:30");
	await dialog.getByRole("button", { name: "Add event" }).click();

	await expect(toast(page, "Event added.")).toBeVisible();
	await expect(page.getByText("Dentist", { exact: true }).first()).toBeVisible();

	await page.getByRole("button", { name: "Delete Dentist" }).click();
	await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
	await expect(toast(page, "Event deleted.")).toBeVisible();
	await expect(page.getByText("No events on this day.")).toBeVisible();
});

test("show a mini calendar in the sidebar and open a date from it", async ({ page, mailbox }) => {
	await openMailbox(page, mailbox);
	await page.getByRole("button", { name: "Extensions" }).click();
	await page.getByRole("button", { name: /Calendar/ }).click();

	const settings = page.getByRole("dialog", { name: "Calendar" });
	await settings.getByRole("switch", { name: "Turn on Calendar" }).click();
	await settings.getByRole("switch", { name: "Show a mini calendar in the sidebar" }).click();
	await settings.getByRole("button", { name: "Save" }).click();
	await expect(toast(page, "Calendar is on.")).toBeVisible();

	const mini = sidebar(page).getByRole("region", { name: "Calendar" });
	await expect(mini.getByText("Today", { exact: true })).toBeVisible();

	// Any month has a 15th, so the test doesn't care which day it runs on.
	const today = new Date();
	const target = new Date(today.getFullYear(), today.getMonth(), 15);
	const key = `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, "0")}-15`;
	await mini.getByRole("button", { name: /\b15$/ }).click();

	// The Calendar page opens on that day.
	await expect(page).toHaveURL(new RegExp(`/ext/calendar\\?date=${key}$`));
	await expect(page.getByRole("heading", { name: /\b15$/ })).toBeVisible();

	// The month collapses to its heading.
	await mini.getByRole("button", { name: "Calendar" }).click();
	await expect(mini.getByText("Today", { exact: true })).toBeHidden();
});

test("keep an event when moving between months", async ({ page, request, mailbox }) => {
	// 2099 so the month navigation never meets the previous test's day.
	await request.put("/api/extensions/calendar", { data: { enabled: true, sidebar: false, events: [] } });
	await openMailbox(page, mailbox);
	await sidebar(page).getByRole("link", { name: "Calendar" }).click();

	await page.getByRole("button", { name: "New event" }).click();
	const dialog = page.getByRole("dialog", { name: "New event" });
	await dialog.getByLabel("Title").fill("Retrospective");
	await dialog.getByLabel("Date").fill("2099-03-15");
	await dialog.getByRole("button", { name: "Add event" }).click();
	await expect(toast(page, "Event added.")).toBeVisible();

	// Adding moves the calendar to that date.
	await expect(page.getByRole("heading", { name: /March 2099/ })).toBeVisible();
	await expect(page.getByText("Retrospective", { exact: true }).first()).toBeVisible();
});
