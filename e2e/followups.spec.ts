import { expect, openMailbox, sidebar, test, toast } from "./fixtures";

// Follow-ups belong to the single dev user, so these tests share them and run in order.
test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ request }) => {
	await request.put("/api/extensions/followups", { data: { enabled: false, followUps: [] } });
});

test.afterAll(async ({ request }) => {
	await request.put("/api/extensions/followups", { data: { enabled: false, followUps: [] } });
});

test("enable Follow-ups from the extensions menu", async ({ page, mailbox }) => {
	await openMailbox(page, mailbox);
	await page.getByRole("button", { name: "Extensions" }).click();
	await page.getByRole("button", { name: /Follow-ups/ }).click();

	const dialog = page.getByRole("dialog", { name: "Follow-ups" });
	await dialog.getByRole("switch", { name: "Turn on Follow-ups" }).click();
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(toast(page, "Follow-ups are on.")).toBeVisible();

	await page.getByRole("button", { name: "Extensions" }).click();
	await expect(page.getByRole("button", { name: /Follow-ups/ })).toContainText("On");
});

test("set a reminder while sending, then see it on the page", async ({ page, request, mailbox }) => {
	await request.put("/api/extensions/followups", { data: { enabled: true, followUps: [] } });
	await openMailbox(page, mailbox);

	await page.getByRole("button", { name: "Compose" }).click();
	await page.getByRole("dialog", { name: "New Message" }).getByLabel("To recipients").fill("Bob <bob@example.net>");
	await page.getByRole("dialog", { name: "New Message" }).getByLabel("Subject").fill("Q3 numbers");

	const compose = page.getByRole("dialog", { name: "Q3 numbers" });
	await compose.getByRole("textbox", { name: "Message body" }).click();
	await page.keyboard.type("Can you send the numbers by Friday?");

	await compose.getByRole("button", { name: "Follow up" }).click();
	await page.getByRole("group", { name: "Follow up" }).getByRole("button", { name: "In 2 days" }).click();
	await compose.getByRole("button", { name: "Send", exact: true }).click();
	await expect(compose).toBeHidden({ timeout: 20_000 });

	await sidebar(page).getByRole("link", { name: "Follow-ups" }).click();
	await expect(page.getByRole("link", { name: "Q3 numbers" })).toBeVisible();
	await expect(page.getByRole("heading", { name: "Upcoming" })).toBeVisible();

	await page.getByRole("button", { name: "Mark Q3 numbers done" }).click();
	await expect(page.getByText("Nothing to chase")).toBeVisible();
});
