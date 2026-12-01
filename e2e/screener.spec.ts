import { deliver, expect, openMailbox, sidebar, test, toast } from "./fixtures";

test("screen first-time senders, allow one and block another", async ({ page, request, mailbox }) => {
	await request.patch(`/api/mailboxes/${mailbox.id}/settings`, { data: { screener: true } });

	await deliver(request, mailbox, {
		subject: "Intro from Nadia",
		from: "Nadia Rahman <nadia@outside.test>",
		text: "Hello Alex, would a short call work?",
	});
	await deliver(request, mailbox, {
		subject: "Too good to be true",
		from: "Prize Desk <junk@outside.test>",
		text: "Claim your prize now.",
	});

	await openMailbox(page, mailbox, "screener");
	await expect(page.getByRole("heading", { name: "Screener" })).toBeVisible();
	await expect(page.getByRole("listitem").filter({ hasText: "Intro from Nadia" })).toBeVisible();
	await expect(page.getByRole("listitem").filter({ hasText: "Too good to be true" })).toBeVisible();
	await expect(sidebar(page).getByRole("link", { name: /^Screener/ })).toBeVisible();

	// Allow: the row leaves the Screener and the conversation lands in the Inbox.
	await page.getByRole("button", { name: "Allow nadia@outside.test" }).click();
	await expect(toast(page, /nadia@outside.test allowed/)).toBeVisible();
	await expect(page.getByRole("listitem").filter({ hasText: "Intro from Nadia" })).toBeHidden();
	await openMailbox(page, mailbox, "inbox");
	await expect(page.getByRole("listitem").filter({ hasText: "Intro from Nadia" })).toBeVisible();

	// Block: the row leaves the Screener and the conversation lands in Spam.
	await openMailbox(page, mailbox, "screener");
	await page.getByRole("button", { name: "Block junk@outside.test" }).click();
	await expect(toast(page, /junk@outside.test blocked/)).toBeVisible();
	await expect(page.getByText("No first-time senders waiting")).toBeVisible();
	await openMailbox(page, mailbox, "spam");
	await expect(page.getByRole("listitem").filter({ hasText: "Too good to be true" })).toBeVisible();
});
