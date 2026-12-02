import { deliver, expect, openMailbox, openMoreFolders, row, sidebar, test, toast } from "./fixtures";

test("mute a conversation with the keyboard, and unmute it later", async ({ page, request, mailbox }) => {
	await deliver(request, mailbox, { from: "Alice Sender <alice@sender.test>", subject: "Chat", messageId: "mute-1@sender.test", text: "Lunch?" });
	await openMailbox(page, mailbox);
	await row(page, "Chat").getByRole("link").click();
	await expect(page.getByRole("heading", { name: "Chat" })).toBeVisible();

	await page.keyboard.press("m");
	await expect(toast(page, "Conversation muted.")).toBeVisible();

	// Muting archives it: the conversation lives in All Mail, labelled Muted.
	await openMoreFolders(page);
	await sidebar(page).getByRole("link", { name: "All Mail" }).click();
	await expect(row(page, "Chat")).toContainText("Muted");

	// A reply stays out of the Inbox while muted.
	await deliver(request, mailbox, {
		from: "Alice Sender <alice@sender.test>",
		subject: "Re: Chat",
		messageId: "mute-2@sender.test",
		inReplyTo: "mute-1@sender.test",
		text: "Still on for lunch?",
	});
	await page.reload();
	await expect(row(page, "Chat")).toContainText("Muted");
	await expect(row(page, "Chat").getByText("2", { exact: true }).first()).toBeVisible();
	await sidebar(page).getByRole("link", { name: /^Inbox/ }).click();
	await expect(page.getByText("Your inbox is empty.")).toBeVisible();

	// Unmuting lets the next reply back into the Inbox.
	await openMoreFolders(page);
	await sidebar(page).getByRole("link", { name: "All Mail" }).click();
	await row(page, "Chat").getByRole("link").click();
	await expect(page.getByRole("heading", { name: "Chat" })).toBeVisible();
	// Unmute from the toolbar's menu, which reflects the conversation's current state.
	await page.getByRole("button", { name: "More actions" }).click();
	await page.getByRole("menuitem", { name: "Unmute" }).click();
	await expect(toast(page, "Conversation unmuted.")).toBeVisible();

	await deliver(request, mailbox, {
		from: "Alice Sender <alice@sender.test>",
		subject: "Re: Chat",
		messageId: "mute-3@sender.test",
		inReplyTo: "mute-2@sender.test",
		text: "One more thing.",
	});
	await page.reload();
	await sidebar(page).getByRole("link", { name: /^Inbox/ }).click();
	await expect(row(page, "Chat")).toBeVisible();
});

test("print a conversation through a hidden same-origin frame", async ({ page, request, mailbox }) => {
	// Headless Chromium's print dialog would block; record the call instead.
	await page.addInitScript(() => {
		window.print = () => {
			(window as unknown as { __printCalls: number }).__printCalls = ((window as unknown as { __printCalls?: number }).__printCalls ?? 0) + 1;
		};
	});
	await deliver(request, mailbox, {
		from: "Bob Builder <bob@sender.test>",
		subject: "Travel plans",
		text: "The train leaves at nine.",
	});
	await openMailbox(page, mailbox);
	await row(page, "Travel plans").getByRole("link").click();
	await expect(page.getByRole("heading", { name: "Travel plans" })).toBeVisible();

	await page.getByRole("button", { name: "Print" }).click();
	const frame = await (await page.locator('iframe[aria-hidden="true"]').elementHandle())!.contentFrame();
	expect(frame).not.toBeNull();
	await expect(frame!.getByRole("heading", { name: "Travel plans" })).toBeVisible();
	await expect(frame!.getByText("The train leaves at nine.")).toBeVisible();
	await expect.poll(() => frame!.evaluate(() => (window as unknown as { __printCalls?: number }).__printCalls ?? 0)).toBeGreaterThan(0);
});
