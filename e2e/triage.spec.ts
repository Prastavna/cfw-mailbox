import { deliver, expect, openMailbox, row, sidebar, test, toast } from "./fixtures";

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("assigns a conversation and keeps an internal note on it", async ({ page, request, mailbox }) => {
	const me = await (await request.get("/api/me")).json();
	// A second person makes this a shared mailbox, which is where triage appears.
	expect(
		(await request.put(`/api/admin/mailboxes/${mailbox.id}/members`, { data: { email: "sam@example.test", role: "member" } })).status(),
	).toBe(200);

	await deliver(request, mailbox, { subject: "Where is my order?", text: "Any update on the delivery?" });
	await openMailbox(page, mailbox);
	await row(page, "Where is my order?").click();
	await expect(page.getByRole("heading", { name: "Where is my order?" })).toBeVisible();

	// Assign it to the signed-in person.
	await page.getByRole("button", { name: /Assign/ }).click();
	await page.getByRole("menuitem", { name: new RegExp(escape(me.email)) }).click();
	await expect(toast(page, `Assigned to ${me.email}.`)).toBeVisible();
	await expect(page.getByTitle(`Assigned to ${me.email}`).first()).toBeVisible();

	// Leave context for the rest of the team, naming somebody so they're notified.
	await page.getByRole("button", { name: /Internal notes/ }).click();
	const note = page.getByLabel("New internal note");
	await note.fill("@sa");
	await page.getByRole("option", { name: /sam@example\.test/ }).click();
	await expect(note).toHaveValue(/@sam /);
	await note.pressSequentially("please check the carrier.");
	await page.getByRole("button", { name: "Add note" }).click();
	await expect(page.locator('[data-mention="sam@example.test"]')).toHaveText("@sam");
	await expect(page.getByRole("button", { name: /Internal notes \(1\)/ })).toBeVisible();
	await page.keyboard.press("Escape");

	// The list carries the assignee, and Assigned to me collects the conversation.
	await openMailbox(page, mailbox);
	await expect(row(page, "Where is my order?").locator(`[title="Assigned to ${me.email}"]`).first()).toBeVisible();
	await sidebar(page).getByRole("link", { name: "Assigned to me" }).click();
	await expect(row(page, "Where is my order?")).toBeVisible();

	// The note survives reopening the conversation, mentions included.
	await row(page, "Where is my order?").click();
	await page.getByRole("button", { name: /Internal notes/ }).click();
	await expect(page.getByText("please check the carrier.")).toBeVisible();
	await expect(page.locator('[data-mention="sam@example.test"]')).toHaveText("@sam");
});
