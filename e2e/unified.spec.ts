import { deliver, expect, test } from "./fixtures";

test("a unified Sent row opens the thread in Sent, not Inbox", async ({ page, request, mailbox }) => {
	const subject = `Unified sent ${crypto.randomUUID().slice(0, 6)}`;
	const draft = await request.post(`/api/mailboxes/${mailbox.id}/drafts`, {
		data: { to: [{ name: "Bob", address: "bob@example.test" }], subject, html: "<p>Sent from the list.</p>" },
	});
	expect(draft.status()).toBe(201);
	const created = await draft.json();
	expect((await request.post(`/api/mailboxes/${mailbox.id}/drafts/${created.id}/send`, { data: {} })).ok()).toBe(true);

	const sent = await (await request.get(`/api/mailboxes/${mailbox.id}/threads?label=SENT`)).json();
	const thread = sent.threads.find((t: { subject: string }) => t.subject === subject);
	expect(thread, "the Sent thread exists").toBeTruthy();

	await page.goto("/unified?label=SENT");
	const rowItem = page.getByRole("listitem").filter({ hasText: subject });
	await expect(rowItem).toBeVisible();
	await expect(rowItem).toContainText(mailbox.address);
	await rowItem.getByRole("link").click();

	// The folder in the URL must be the source list, so Back and the folder view stay correct.
	await expect(page).toHaveURL(new RegExp(`/mail/${mailbox.id}/sent/${thread.id}(\\?|$)`));
	await expect(page.getByRole("heading", { name: subject })).toBeVisible();
});

test("a new message appears in the unified list without a reload", async ({ page, request, mailbox }) => {
	const subject = `Unified live ${crypto.randomUUID().slice(0, 6)}`;
	await page.goto("/unified");
	await expect(page.getByRole("heading", { name: "All mailboxes", exact: true })).toBeVisible();

	await deliver(request, mailbox, { subject, text: "Arrived while the list was open." });
	// The page polls while visible (there is no single mailbox socket here).
	await expect(page.getByRole("listitem").filter({ hasText: subject })).toBeVisible({ timeout: 35_000 });
});
