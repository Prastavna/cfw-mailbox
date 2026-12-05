import { expect, test, toast } from "./fixtures";

test("pause, edit and reorder filters", async ({ page, mailbox }) => {
	await page.goto(`/mail/${mailbox.id}/settings?tab=filters`);
	const settings = page.getByRole("main");

	await settings.getByLabel("Matches").fill("from:a@example.test");
	await settings.getByRole("checkbox", { name: "Star it" }).check();
	await settings.getByRole("button", { name: "Create filter" }).click();
	await expect(toast(page, "Filter created.").last()).toBeVisible();

	await settings.getByLabel("Matches").fill("from:b@example.test");
	await settings.getByRole("checkbox", { name: "Mark as important" }).check();
	await settings.getByRole("button", { name: "Create filter" }).click();
	await expect(toast(page, "Filter created.").last()).toBeVisible();

	const rows = settings.getByRole("listitem");
	await expect(rows).toHaveCount(2);
	await expect(rows.nth(0)).toContainText("1.");
	await expect(rows.nth(0)).toContainText("from:a@example.test");

	// A paused rule keeps its place but is visibly out of action.
	await settings.getByRole("checkbox", { name: "Pause filter from:a@example.test" }).click();
	await expect(toast(page, "Filter paused.")).toBeVisible();
	await expect(rows.nth(0)).toContainText("Paused");
	await expect(settings.getByRole("checkbox", { name: "Resume filter from:a@example.test" })).not.toBeChecked();

	// Editing reuses the form and changes both the match and the actions.
	await settings.getByRole("button", { name: "Edit filter from:b@example.test" }).click();
	await expect(settings.getByRole("heading", { name: "Edit filter" })).toBeVisible();
	await settings.getByLabel("Matches").fill("from:c@example.test");
	await settings.getByRole("checkbox", { name: "Mark as important" }).uncheck();
	await settings.getByRole("checkbox", { name: "Star it" }).check();
	await settings.getByRole("button", { name: "Save filter" }).click();
	await expect(toast(page, "Filter saved.")).toBeVisible();
	await expect(rows.nth(1)).toContainText("from:c@example.test");
	await expect(rows.nth(1)).toContainText("Star it");

	// Moving a rule up changes the run order shown in the list.
	await settings.getByRole("button", { name: "Move filter from:c@example.test up" }).click();
	await expect(rows.nth(0)).toContainText("from:c@example.test");
	await expect(rows.nth(1)).toContainText("from:a@example.test");
	await expect(rows.nth(0)).toContainText("1.");
	await expect(rows.nth(1)).toContainText("2.");
});
