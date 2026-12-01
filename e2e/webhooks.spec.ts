import { expect, openMailbox, test } from "./fixtures";

test("an admin adds a webhook, sees the secret once, and deletes it", async ({ page, mailbox }) => {
	await openMailbox(page, mailbox);
	await page.goto(`/mail/${mailbox.id}/advanced`);

	await page.getByRole("tab", { name: /Webhooks/ }).click();
	await page.getByRole("button", { name: "Add webhook" }).click();

	const form = page.getByRole("dialog", { name: "Add a webhook" });
	await form.getByLabel("Name").fill("Billing events");
	await form.getByLabel("Endpoint URL").fill("https://hooks.example.com/mailbox");
	// The current mailbox is selected by default; the URL guard and event list are exercised here.
	await expect(form.getByRole("checkbox", { name: "message.received" })).toBeChecked();
	await form.getByRole("button", { name: "Add webhook" }).click();

	const secret = page.getByRole("dialog", { name: "Copy your signing secret now" });
	await expect(secret).toBeVisible();
	await expect(secret.getByLabel("Webhook signing secret")).toHaveValue(/^[0-9a-f]{64}$/);
	await secret.getByRole("button", { name: "Done" }).click();

	const endpoint = page.getByRole("listitem").filter({ hasText: "Billing events" });
	await expect(endpoint).toBeVisible();
	await expect(endpoint).toContainText("https://hooks.example.com/mailbox");
	await expect(endpoint.getByText("message.received")).toBeVisible();
	await expect(endpoint).toContainText("No deliveries yet");

	await endpoint.getByRole("button", { name: "Delete Billing events" }).click();
	await page.getByRole("dialog", { name: 'Delete "Billing events"?' }).getByRole("button", { name: "Delete" }).click();
	await expect(endpoint).toHaveCount(0);
});

test("a webhook URL must be https", async ({ page, mailbox }) => {
	await openMailbox(page, mailbox);
	await page.goto(`/mail/${mailbox.id}/advanced`);
	await page.getByRole("tab", { name: /Webhooks/ }).click();
	await page.getByRole("button", { name: "Add webhook" }).click();

	const form = page.getByRole("dialog", { name: "Add a webhook" });
	await form.getByLabel("Name").fill("Insecure");
	await form.getByLabel("Endpoint URL").fill("http://example.com/hook");
	// The submit stays disabled until the URL is https.
	await expect(form.getByRole("button", { name: "Add webhook" })).toBeDisabled();
	await form.getByRole("button", { name: "Cancel" }).click();
});
