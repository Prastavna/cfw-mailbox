import { expect, openMailbox, test } from "./fixtures";

test("the compose dialog is marked modal", async ({ page, mailbox }) => {
	await openMailbox(page, mailbox);
	await page.getByRole("button", { name: "Compose" }).click();
	await expect(page.getByRole("dialog", { name: "New Message" })).toHaveAttribute("aria-modal", "true");
});

test("Tab does not leave the compose dialog", async ({ page, mailbox }) => {
	await openMailbox(page, mailbox);
	await page.getByRole("button", { name: "Compose" }).click();
	const dialog = page.getByRole("dialog", { name: "New Message" });
	await expect(dialog).toBeVisible();

	// Walk the whole focus order forwards and backwards from the subject field.
	const subject = dialog.getByLabel("Subject");
	for (const key of ["Tab", "Shift+Tab"]) {
		await subject.focus();
		for (let step = 1; step <= 25; step++) {
			await page.keyboard.press(key);
			const inside = await dialog.evaluate((element) => element.contains(document.activeElement));
			expect(inside, `${key} ${step} left the dialog`).toBe(true);
		}
	}
});
