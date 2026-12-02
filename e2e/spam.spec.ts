import { deliver, expect, openMailbox, openMoreFolders, row, sidebar, test, toast } from "./fixtures";

const FAILED = ["Authentication-Results: mx.test; spf=fail; dkim=none; dmarc=fail"];
const PASSED = ["Authentication-Results: mx.test; spf=pass; dkim=pass; dmarc=pass"];

test("unverified mail goes to Spam with a warning, and the sender can be blocked", async ({ page, request, mailbox }) => {
	await deliver(request, mailbox, { subject: "Phish", messageId: "spam-1@sender.test", extraHeaders: FAILED });
	await deliver(request, mailbox, { subject: "Genuine", messageId: "spam-2@sender.test", extraHeaders: PASSED });
	await openMailbox(page, mailbox);

	await expect(row(page, "Genuine")).toBeVisible();
	await expect(row(page, "Phish")).toBeHidden();

	await openMoreFolders(page);
	await sidebar(page).getByRole("link", { name: /^Spam/ }).click();
	await row(page, "Phish").getByRole("link").click();
	await expect(page.getByText("This message looks suspicious")).toBeVisible();
	await expect(page.getByText(/DMARC fail/)).toBeVisible();

	await page.getByRole("button", { name: "Block sender" }).click();
	await expect(toast(page, "alice@sender.test blocked.")).toBeVisible();

	// The block list has the address, and accepts a whole domain.
	await page.getByRole("button", { name: "Settings" }).click();
	const settings = page.getByRole("dialog", { name: "Settings" });
	await expect(settings.getByText("alice@sender.test")).toBeVisible();
	await settings.getByLabel("Address or domain to block").fill("@bulk.test");
	await settings.getByRole("button", { name: "Block", exact: true }).click();
	await expect(toast(page, /bulk\.test blocked\./)).toBeVisible();
	await expect(settings.getByText(/bulk\.test/)).toBeVisible();
	await settings.getByRole("button", { name: "Close" }).click();

	await deliver(request, mailbox, { from: "Promo <promo@bulk.test>", subject: "Bulk offer", messageId: "spam-3@sender.test" });
	await openMoreFolders(page);
	await sidebar(page).getByRole("link", { name: /^Spam/ }).click();
	await expect(row(page, "Bulk offer")).toBeVisible();

	// Unblocking an address lets it back into the Inbox.
	await page.getByRole("button", { name: "Settings" }).click();
	await settings.getByRole("button", { name: "Unblock alice@sender.test" }).click();
	await expect(toast(page, "Sender unblocked.")).toBeVisible();
	await expect(settings.getByText("alice@sender.test")).toBeHidden();
});

test("turning off Spam filtering keeps unverified mail in the Inbox, but still warns", async ({ page, request, mailbox }) => {
	await openMailbox(page, mailbox);
	await page.getByRole("button", { name: "Settings" }).click();
	const settings = page.getByRole("dialog", { name: "Settings" });
	await settings.getByRole("switch", { name: "Move suspicious mail to Spam" }).click();
	await settings.getByRole("button", { name: "Save changes" }).click();
	await expect(toast(page, "Settings saved.")).toBeVisible();

	await deliver(request, mailbox, { subject: "Unverified", messageId: "spam-4@sender.test", extraHeaders: FAILED });
	await page.reload();
	await expect(row(page, "Unverified")).toBeVisible();
	await row(page, "Unverified").getByRole("link").click();
	await expect(page.getByText("This message looks suspicious")).toBeVisible();
});
