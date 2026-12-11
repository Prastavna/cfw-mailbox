import { expect, openMailbox, sidebar, test } from "./fixtures";

test("switches the account menu between two mailboxes and updates the context", async ({ page, request, mailbox }) => {
	const address = `second-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`;
	const created = await request.post("/api/admin/mailboxes", {
		data: { address, displayName: "Second Inbox" },
	});
	expect(created.status()).toBe(201);
	const second = await created.json();

	try {
		await openMailbox(page, mailbox);
		const firstTrigger = page.getByRole("button", { name: `Account: ${mailbox.address}. Switch mailbox` });
		await expect(firstTrigger).toBeVisible();

		await firstTrigger.click();
		await page.getByRole("menuitem").filter({ hasText: address }).click();
		await expect(page).toHaveURL(new RegExp(`/mail/${second.id}/inbox$`));
		await expect(page.getByRole("button", { name: `Account: ${address}. Switch mailbox` })).toBeVisible();
		await expect(sidebar(page).getByRole("link", { name: /^Inbox/ })).toHaveAttribute("href", `/mail/${second.id}/inbox`);

		// Back again: the URL and the header follow the person's choice.
		await page.getByRole("button", { name: `Account: ${address}. Switch mailbox` }).click();
		await page.getByRole("menuitem").filter({ hasText: mailbox.address }).click();
		await expect(page).toHaveURL(new RegExp(`/mail/${mailbox.id}/inbox$`));
		await expect(page.getByRole("button", { name: `Account: ${mailbox.address}. Switch mailbox` })).toBeVisible();
		await expect(sidebar(page).getByRole("link", { name: /^Inbox/ })).toHaveAttribute("href", `/mail/${mailbox.id}/inbox`);
	} finally {
		await page.goto("about:blank");
		await request.delete(`/api/admin/mailboxes/${second.id}`).catch(() => null);
	}
});

test("opens the account page from the avatar menu", async ({ page, mailbox }) => {
	await openMailbox(page, mailbox);
	await page.getByRole("button", { name: `Account: ${mailbox.address}. Switch mailbox` }).click();
	await page.getByRole("menuitem", { name: "Account" }).click();
	await expect(page).toHaveURL(/\/account$/);
	await expect(page.getByRole("heading", { name: "Signed in as" })).toBeVisible();
	await expect(page.getByRole("link", { name: "Sign out" })).toHaveAttribute("href", "/cdn-cgi/access/logout");
	await expect(page.getByText(mailbox.address)).toBeVisible();
});
