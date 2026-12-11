import { deliver, expect, openMailbox, row, test } from "./fixtures";

test("reply all keeps To and Cc, and forward quotes the original", async ({ page, request, mailbox }) => {
	await deliver(request, mailbox, {
		from: "Alice Sender <alice@sender.test>",
		subject: "Team lunch",
		text: "Friday at 7?",
		extraHeaders: ["Cc: Casey Copy <casey@sender.test>"],
	});
	await openMailbox(page, mailbox);
	await row(page, "Team lunch").getByRole("link").click();

	// Reply all addresses the sender and keeps the other recipient in Cc.
	await page.getByRole("button", { name: "Reply all" }).click();
	const reply = page.getByRole("dialog", { name: "Re: Team lunch" });
	await expect(reply).toBeVisible();
	await expect(reply.getByLabel("To recipients").locator("..")).toContainText("Alice Sender");
	await expect(reply.getByLabel("Cc recipients").locator("..")).toContainText("Casey Copy");
	await expect(reply.getByLabel("Cc recipients").locator("..")).not.toContainText(mailbox.address);
	await reply.getByRole("button", { name: "Show trimmed content" }).click();
	const replyQuote = reply.frameLocator('iframe[title="Quoted message"]');
	await expect(replyQuote.locator("body")).toContainText("Friday at 7?");
	await reply.getByRole("button", { name: "Discard draft" }).click();
	await expect(reply).toBeHidden();

	// Forward starts with no recipient and quotes the whole message.
	await page.getByRole("button", { name: "Forward", exact: true }).click();
	const forward = page.getByRole("dialog", { name: "Fwd: Team lunch" });
	await expect(forward).toBeVisible();
	await expect(forward.getByLabel("To recipients")).toHaveValue("");
	const forwardQuote = forward.frameLocator('iframe[title="Quoted message"]');
	await expect(forwardQuote.locator("body")).toContainText("---------- Forwarded message ---------");
	await expect(forwardQuote.locator("body")).toContainText("Friday at 7?");
	await forward.getByRole("button", { name: "Discard draft" }).click();
	await expect(forward).toBeHidden();

	// Nothing was sent by the two drafts.
	const sent = await (await request.get(`/api/mailboxes/${mailbox.id}/threads?label=SENT`)).json();
	expect(sent.threads).toEqual([]);
});
