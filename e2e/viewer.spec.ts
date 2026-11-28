import type { Page } from "@playwright/test";
import { deliver, expect, openMailbox, row, sidebar, test, type TestMailbox } from "./fixtures";

/** Pretends the signed-in user is a read-only delegate: the dev account is always an admin. */
async function asViewer(page: Page, mailbox: TestMailbox) {
	await page.route("**/api/me", async (route) => {
		if (route.request().method() !== "GET") return route.continue();
		const response = await route.fetch();
		const me = await response.json();
		me.mailboxes = me.mailboxes.map((m: { id: string }) => (m.id === mailbox.id ? { ...m, role: "viewer" } : m));
		await route.fulfill({ response, json: me });
	});
}

test("read-only viewers see the banner and no editing controls", async ({ page, request, mailbox }) => {
	await deliver(request, mailbox, { from: "Alice Sender <alice@sender.test>", subject: "Read only", text: "For your information." });
	await asViewer(page, mailbox);
	await openMailbox(page, mailbox);

	await expect(page.getByText("You have read-only access to this mailbox.")).toBeVisible();
	await expect(page.getByRole("button", { name: "Compose" })).toHaveCount(0);
	await expect(sidebar(page).getByRole("button", { name: "Create new label" })).toHaveCount(0);
	await expect(row(page, "Read only").getByRole("checkbox")).toHaveCount(0);

	// Reading works; replying, archiving and the message menu do not.
	await row(page, "Read only").getByRole("link").click();
	await expect(page.getByRole("heading", { name: "Read only" })).toBeVisible();
	await expect(page.getByRole("button", { name: "Print" })).toBeVisible();
	await expect(page.getByRole("button", { name: /^Reply/ })).toHaveCount(0);
	await expect(page.getByRole("button", { name: /Archive|Mark as spam|Move to Trash/ })).toHaveCount(0);

	// Settings only offers per-device preferences.
	await page.getByRole("button", { name: "Settings" }).click();
	const settings = page.getByRole("dialog", { name: "Settings" });
	await expect(settings.getByRole("tab", { name: "This device" })).toBeVisible();
	await expect(settings.getByRole("tab", { name: "General" })).toHaveCount(0);
	await expect(settings.getByRole("tab", { name: "Vacation" })).toHaveCount(0);
	await expect(settings.getByRole("tab", { name: "Filters" })).toHaveCount(0);
});
