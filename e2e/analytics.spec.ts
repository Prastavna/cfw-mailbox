import { deliver, expect, openMailbox, sidebar, test } from "./fixtures";

test("analytics summarises a mailbox for each range and tab", async ({ page, mailbox }) => {
	await page.request.patch(`/api/mailboxes/${mailbox.id}/settings`, { data: { undoSendSeconds: 0 } });
	await openMailbox(page, mailbox);
	await deliver(page.request, mailbox, {
		from: "Alice Sender <alice@sender.test>",
		subject: "Analytics inbound",
		text: "One message in, so the Inbound tab has something to count.",
	});

	// One sent message, so the Sent KPI is non-zero.
	await page.getByRole("button", { name: "Compose" }).click();
	const compose = page.getByRole("dialog", { name: "New Message" });
	await compose.getByLabel("To recipients").fill("Bob <bob@example.net>");
	await compose.getByLabel("Subject").fill("Analytics outbound");
	const window = page.getByRole("dialog", { name: "Analytics outbound" });
	await window.getByRole("textbox", { name: "Message body" }).click();
	await page.keyboard.type("Hello there");
	await window.getByRole("button", { name: "Send", exact: true }).click();
	await expect(window).toBeHidden({ timeout: 20_000 });

	await sidebar(page).getByRole("link", { name: "Analytics" }).click();
	await expect(page.getByRole("heading", { name: "Analytics", level: 1 })).toBeVisible();
	await expect(page.getByRole("group", { name: "Sent: 1" })).toBeVisible({ timeout: 20_000 });
	await expect(page.getByRole("group", { name: "Received: 1" })).toBeVisible();
	await expect(page.getByRole("img", { name: /Sent and received mail per day: 30 days/ })).toBeVisible();

	const week = page.getByRole("button", { name: "7 days" });
	await week.click();
	await expect(week).toHaveAttribute("aria-pressed", "true");
	await expect(page.getByRole("img", { name: /Sent and received mail per day: 7 days/ })).toBeVisible();

	const quarter = page.getByRole("button", { name: "90 days" });
	await quarter.click();
	await expect(quarter).toHaveAttribute("aria-pressed", "true");
	await expect(page.getByRole("img", { name: /Sent and received mail per day: 90 days/ })).toBeVisible();

	await page.getByRole("tab", { name: "Engagement" }).click();
	await expect(page.getByRole("columnheader", { name: "Subject" })).toBeVisible();
	await expect(page.getByRole("link", { name: "Analytics outbound" })).toBeVisible();

	await page.getByRole("tab", { name: "Inbound" }).click();
	await expect(page.getByRole("columnheader", { name: "Sender" })).toBeVisible();
	await expect(page.getByText("alice@sender.test")).toBeVisible();

	await page.getByRole("tab", { name: "Usage" }).click();
	await expect(page.getByRole("progressbar", { name: "Database size used" })).toBeVisible();
	await expect(page.getByRole("group", { name: /^Messages: / })).toBeVisible();
});
