import { expect, openMailbox, sidebar, test, toast } from "./fixtures";

// Calendar belongs to the single dev user, so these tests share it and run in order.
test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ request }) => {
	await request.put("/api/extensions/calendar", { data: { enabled: false, events: [] } });
});

test.afterAll(async ({ request }) => {
	await request.put("/api/extensions/calendar", { data: { enabled: false, events: [] } });
});

test("enable Calendar and add an event to today", async ({ page, mailbox }) => {
	await openMailbox(page, mailbox);
	await page.getByRole("button", { name: "Extensions" }).click();
	await page.getByRole("button", { name: /Calendar/ }).click();

	const settings = page.getByRole("dialog", { name: "Calendar" });
	await settings.getByRole("switch", { name: "Turn on Calendar" }).click();
	await settings.getByRole("button", { name: "Save" }).click();
	await expect(toast(page, "Calendar is on. It's in the sidebar.")).toBeVisible();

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

test("keep an event when moving between months", async ({ page, request, mailbox }) => {
	// 2099 so the month navigation never meets the previous test's day.
	await request.put("/api/extensions/calendar", { data: { enabled: true, events: [] } });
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
