import { deliver, expect, openMailbox, row, test, toast } from "./fixtures";

test("routes matching mail to a member with a filter", async ({ page, request, mailbox }) => {
	// A second person makes this a shared mailbox, so a filter has somebody to route to.
	expect(
		(await request.put(`/api/admin/mailboxes/${mailbox.id}/members`, { data: { email: "sam@example.test", role: "member" } })).status(),
	).toBe(200);
	await deliver(request, mailbox, { from: "Client <client@other.test>", subject: "Route me" });

	await page.goto(`/mail/${mailbox.id}/settings?tab=filters`);
	const settings = page.getByRole("main");
	await expect(settings.getByLabel("Matches")).toBeVisible();
	await settings.getByLabel("Matches").fill("from:client@other.test");

	// Test before saving: the rule sees the conversation already in the mailbox.
	await settings.getByRole("button", { name: "Test", exact: true }).click();
	await expect(settings.getByText("Matches 1 conversation: Route me")).toBeVisible();

	await settings.getByRole("checkbox", { name: "Assign conversations" }).check();
	await settings.getByLabel("Member to assign").selectOption("sam@example.test");
	await settings.getByRole("checkbox", { name: /Also apply filter/ }).check();
	await settings.getByRole("button", { name: "Create filter" }).click();
	await expect(toast(page, "Filter created and applied to 1 conversation.")).toBeVisible();

	// The backfill gives the existing conversation to Sam.
	await openMailbox(page, mailbox, "all");
	await expect(row(page, "Route me").locator('[title="Assigned to sam@example.test"]').first()).toBeVisible();

	// And the rule keeps doing it as new mail arrives.
	await deliver(request, mailbox, { from: "Client <client@other.test>", subject: "Route this too" });
	await expect(row(page, "Route this too").locator('[title="Assigned to sam@example.test"]').first()).toBeVisible();
});
