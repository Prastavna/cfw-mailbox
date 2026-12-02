import { expect, openMailbox, openMoreFolders, row, sidebar, test, toast } from "./fixtures";

const pad = (n: number) => String(n).padStart(2, "0");
const dateIn = (days: number) => {
	const d = new Date();
	d.setDate(d.getDate() + days);
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

test("schedule a message, find it in Scheduled, and edit it back into a draft", async ({ page, mailbox }) => {
	await openMailbox(page, mailbox);

	await page.getByRole("button", { name: "Compose" }).click();
	const compose = page.getByRole("dialog", { name: "New Message" });
	await compose.getByLabel("To recipients").fill("Bob <bob@example.net>");
	await page.getByRole("textbox", { name: "Message body" }).click();
	await page.keyboard.type("This should arrive in a few days.");
	await page.getByLabel("Subject").fill("Later please");

	await page.getByRole("button", { name: "Schedule send" }).click();
	const menu = page.getByRole("menu");
	await expect(menu.getByRole("menuitem", { name: /Tomorrow morning/ })).toBeVisible();
	await menu.getByRole("menuitem", { name: /Pick date & time/ }).click();

	const picker = page.getByRole("dialog", { name: "Schedule send" });
	await picker.getByLabel("Date").fill(dateIn(3));
	await picker.getByLabel("Time").fill("09:00");
	await picker.getByRole("button", { name: "Schedule" }).click();

	await expect(toast(page, /Message scheduled for/)).toBeVisible();
	await expect(page.getByRole("dialog", { name: "Later please" })).toBeHidden();

	// It waits in Scheduled, marked as such.
	await openMoreFolders(page);
	await sidebar(page).getByRole("link", { name: "Scheduled" }).click();
	await expect(row(page, "Later please")).toBeVisible();
	await expect(row(page, "Later please")).toContainText("Scheduled");
	await expect(page.getByRole("link", { name: /Scheduled, Later please/ })).toBeVisible();

	// Opening it cancels the schedule and puts it back in the composer.
	await row(page, "Later please").getByRole("link").click();
	await expect(toast(page, "Schedule cancelled. The message is a draft again.")).toBeVisible();
	const draft = page.getByRole("dialog", { name: "Later please" });
	await expect(draft).toBeVisible();
	await expect(draft.getByRole("textbox", { name: "Message body" })).toContainText("This should arrive in a few days.");

	await draft.getByRole("button", { name: "Discard draft" }).click();
	await expect(page.getByText("No conversations in Scheduled.")).toBeVisible();

	await sidebar(page).getByRole("link", { name: "Drafts" }).click();
	await expect(page.getByText("No conversations in Drafts.")).toBeVisible();
});
