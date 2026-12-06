import { expect, openMailbox, openMoreFolders, row, sidebar, test, toast } from "./fixtures";

test("send a personalized mail merge to a group, then stop the rest", async ({ page, request, mailbox }) => {
	const members = [
		["Ada Lovelace", "ada@sender.test"],
		["Ben Ode", "ben@sender.test"],
		["Cara Diaz", "cara@sender.test"],
		["Dev Patel", "dev@sender.test"],
		["Eve Stone", "eve@sender.test"],
		["Finn Moss", "finn@sender.test"],
		["Gia Rossi", "gia@sender.test"],
	].map(([name, address]) => ({ name, address }));
	await request.post(`/api/mailboxes/${mailbox.id}/address-book/groups`, { data: { name: "Launch team", members } });
	await openMailbox(page, mailbox);

	await page.getByRole("button", { name: "Compose" }).click();
	const compose = page.getByRole("dialog", { name: "New Message" });
	await compose.getByLabel("Subject").fill("Hello {{first}}");
	await page.getByRole("textbox", { name: "Message body" }).click();
	await page.keyboard.type("Dear {{name}}, welcome aboard.");
	await page.getByRole("button", { name: "Schedule send" }).click();
	await page.getByRole("menuitem", { name: "Mail merge…" }).click();

	const dialog = page.getByRole("dialog", { name: "Mail merge" });
	await expect(dialog.getByLabel("Send to a group")).toHaveValue(/.+/);
	await expect(dialog).toContainText("7 messages");
	await expect(dialog).toContainText("Preview for Ada Lovelace: Hello Ada");
	await dialog.getByRole("button", { name: "Send 7 messages" }).click();

	// Creating a merge queues it; the mailbox alarm sends the first paced batch.
	await expect(toast(page, /Mail merge started: 0 of 7 sent/)).toBeVisible({ timeout: 20_000 });
	await expect(page.getByRole("textbox", { name: "Message body" })).toBeHidden();
	await toast(page, /Mail merge started/).getByRole("button", { name: "View scheduled" }).click();
	await openMoreFolders(page);
	await expect(page).toHaveURL(/\/scheduled$/);
	const merges = page.getByLabel("Mail merges");
	await expect(merges).toContainText("5 of 7 sent", { timeout: 20_000 });
	await merges.getByRole("button", { name: "Stop remaining" }).click();
	await expect(toast(page, /2 messages were not sent/)).toBeVisible();
	await expect(merges).toBeHidden();

	// The first five were already delivered, each to one person and personalized.
	await sidebar(page).getByRole("link", { name: "Sent" }).click();
	await expect(row(page, "Hello Ada")).toBeVisible({ timeout: 20_000 });
	await expect(row(page, "Hello Ben")).toBeVisible();
	await row(page, "Hello Ada").getByRole("link").click();
	await expect(page.getByRole("heading", { name: "Hello Ada" })).toBeVisible();
	await expect(page.frameLocator("iframe").first().locator("body")).toContainText("Dear Ada Lovelace, welcome aboard.");
});
