import { expect, openMailbox, test, toast } from "./fixtures";

test("saves and previews an age-based cleanup policy", async ({ page, mailbox }) => {
	await openMailbox(page, mailbox);
	await page.goto(`/mail/${mailbox.id}/settings`);

	const main = page.getByRole("main");
	await expect(main.getByRole("heading", { name: "Clean up old mail" })).toBeVisible();
	await main.getByRole("switch", { name: "Clean up old mail automatically" }).click();
	await main.getByLabel("Archive age").selectOption("365");

	// The preview reads the current draft, before it is saved.
	await main.getByRole("button", { name: "Preview" }).click();
	await expect(main.getByRole("status")).toContainText("Would archive");

	await main.getByRole("button", { name: "Save retention" }).click();
	await expect(toast(page, "Retention saved.")).toBeVisible();
	await expect(main.getByRole("button", { name: "Clean up now" })).toBeEnabled();
});
