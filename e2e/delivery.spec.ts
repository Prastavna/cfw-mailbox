import { expect, openMailbox, row, sidebar, test } from "./fixtures";

test("a sent message shows its delivery status and timeline", async ({ page, mailbox }) => {
	await page.request.patch(`/api/mailboxes/${mailbox.id}/settings`, { data: { undoSendSeconds: 0 } });
	await openMailbox(page, mailbox);

	await page.getByRole("button", { name: "Compose" }).click();
	const compose = page.getByRole("dialog", { name: "New Message" });
	await compose.getByLabel("To recipients").fill("Bob <bob@example.net>");
	await compose.getByLabel("Subject").fill("Delivery ledger");
	const window = page.getByRole("dialog", { name: "Delivery ledger" });
	await window.getByRole("textbox", { name: "Message body" }).click();
	await page.keyboard.type("Hello there");
	await window.getByRole("button", { name: "Send", exact: true }).click();
	await expect(window).toBeHidden({ timeout: 20_000 });

	await sidebar(page).getByRole("link", { name: "Sent" }).click();
	const sent = row(page, "Delivery ledger");
	await expect(sent).toBeVisible({ timeout: 20_000 });
	// The compact mark after the date: one tick for "handed to Email Service".
	await expect(sent.getByRole("img", { name: "Sent" })).toBeVisible();

	await sent.getByRole("link").click();
	const delivery = page.getByRole("button", { name: /^Delivery/ });
	await expect(delivery).toBeVisible();
	await expect(delivery).toHaveAttribute("aria-expanded", "false");
	await delivery.click();
	await expect(delivery).toHaveAttribute("aria-expanded", "true");

	const timeline = page.locator("ol").filter({ hasText: "Queued" });
	await expect(timeline).toContainText("Queued");
	await expect(timeline).toContainText("Sent");
});
