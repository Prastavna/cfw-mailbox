import { expect, test, toast } from "./fixtures";

test("a saved setting survives a reload", async ({ page, request, mailbox }) => {
	const signature = `Persisted signature ${crypto.randomUUID().slice(0, 8)}`;
	await page.goto(`/mail/${mailbox.id}/settings`);
	const main = page.getByRole("main");
	await main.getByLabel("Signature", { exact: true }).fill(signature);
	await main.getByRole("button", { name: "Save changes" }).click();
	await expect(toast(page, "Settings saved.")).toBeVisible();

	await page.reload();
	await expect(page.getByRole("main").getByLabel("Signature", { exact: true })).toHaveValue(signature);
	const saved = await (await request.get(`/api/mailboxes/${mailbox.id}/settings`)).json();
	expect(saved.signature).toBe(signature);
});

// The general and vacation forms share one Save button, so moving between those
// tabs with edits asks first instead of silently dropping them.
test("warns before switching tabs with unsaved changes", async ({ page, mailbox }) => {
	await page.goto(`/mail/${mailbox.id}/settings`);
	const main = page.getByRole("main");
	await main.getByLabel("Signature", { exact: true }).fill("Unsaved edit");
	await main.getByRole("tab", { name: "Vacation" }).click();

	const guard = page.getByRole("dialog", { name: "Discard unsaved changes?" });
	await expect(guard).toBeVisible();
	await guard.getByRole("button", { name: "Cancel" }).click();
	await expect(guard).toBeHidden();
	await expect(main.getByRole("tab", { name: "General", selected: true })).toBeVisible();
	await expect(main.getByLabel("Signature", { exact: true })).toHaveValue("Unsaved edit");

	// Discarding moves to the tab and restores the saved value.
	await main.getByRole("tab", { name: "Vacation" }).click();
	await page.getByRole("dialog", { name: "Discard unsaved changes?" }).getByRole("button", { name: "Discard changes" }).click();
	await expect(page).toHaveURL(/[?&]tab=vacation/);
	await main.getByRole("tab", { name: "General" }).click();
	await expect(main.getByLabel("Signature", { exact: true })).not.toHaveValue("Unsaved edit");
});
