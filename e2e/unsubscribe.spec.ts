import { deliver, expect, openMailbox, row, test, toast } from "./fixtures";

// Unsubscribe belongs to the single dev user, so these tests share it and run in order.
test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ request }) => {
	await request.put("/api/extensions/unsubscribe", { data: { enabled: false } });
});

test.afterAll(async ({ request }) => {
	await request.put("/api/extensions/unsubscribe", { data: { enabled: false } });
});

test("enable Unsubscribe from the extensions menu", async ({ page, mailbox }) => {
	await openMailbox(page, mailbox);
	await page.getByRole("button", { name: "Extensions" }).click();
	await page.getByRole("button", { name: /Unsubscribe/ }).click();

	const dialog = page.getByRole("dialog", { name: "Unsubscribe" });
	await dialog.getByRole("switch", { name: "Turn on Unsubscribe" }).click();
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(toast(page, "Unsubscribe is on.")).toBeVisible();

	await page.getByRole("button", { name: "Extensions" }).click();
	await expect(page.getByRole("button", { name: /Unsubscribe/ })).toContainText("On");
});

test("read a newsletter's unsubscribe address from the conversation", async ({ page, request, mailbox }) => {
	await request.put("/api/extensions/unsubscribe", { data: { enabled: true } });
	await deliver(request, mailbox, {
		from: "Weekly <weekly@newsletter.test>",
		subject: "This week in edges",
		text: "News, links and a way out at the bottom.",
		extraHeaders: ["List-Id: <weekly.example.test>", "List-Unsubscribe: <mailto:unsub@example.test>"],
	});
	await openMailbox(page, mailbox);

	await row(page, "This week in edges").getByRole("link").click();
	await page.getByRole("button", { name: "Unsubscribe" }).click();

	const panel = page.getByRole("group", { name: "Unsubscribe" });
	await expect(panel).toContainText("From Weekly");
	await expect(panel.getByRole("link", { name: "unsub@example.test" })).toHaveAttribute("href", "mailto:unsub@example.test");
	await expect(panel).toContainText("Mailing list: weekly.example.test");
});
