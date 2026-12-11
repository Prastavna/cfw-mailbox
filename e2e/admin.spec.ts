import { expect, test, toast } from "./fixtures";

/** Directory management: a new domain, a mailbox on it, and the panels under that mailbox. */
test("admin creates a domain and mailbox, then edits aliases, members, health, backups and audit", async ({ page, request }) => {
	const domain = `admin-${crypto.randomUUID().slice(0, 8)}.test`;
	const address = `desk@${domain}`;
	const member = `teammate-${crypto.randomUUID().slice(0, 6)}@example.test`;

	try {
		await page.goto("/admin");
		await expect(page.getByRole("heading", { name: "Setup", exact: true })).toBeVisible();
		await expect(page.getByText(/required checks done/)).toBeVisible();
		const domainsSection = page.locator("section").filter({ has: page.getByRole("heading", { name: "Domains", exact: true }) });
		const mailboxesSection = page.locator("section").filter({ has: page.getByRole("heading", { name: "Mailboxes", exact: true }) });

		// Add the domain and check the setup health chips render for it.
		await domainsSection.getByLabel("Add domain").fill(domain);
		await domainsSection.getByRole("button", { name: "Add", exact: true }).click();
		await expect(toast(page, `Added ${domain}.`)).toBeVisible();
		const domainRow = domainsSection.getByRole("listitem").filter({ hasText: domain });
		await expect(domainRow).toBeVisible();
		for (const label of ["Mailboxes:", "Receiving:", "Sending:", "Catch-all:", "Aliases:"]) {
			await expect(domainRow.getByText(new RegExp(`^${label}`))).toBeVisible();
		}

		// Create a mailbox on the new domain through the form.
		await mailboxesSection.getByLabel("Address").fill("desk");
		await mailboxesSection.getByLabel("Domain").selectOption(domain);
		await mailboxesSection.getByLabel("Display name").fill("Desk Team");
		await mailboxesSection.getByRole("button", { name: "Create mailbox" }).click();
		await expect(toast(page, `Created ${address}.`)).toBeVisible();
		const mailboxRow = mailboxesSection.getByRole("listitem").filter({ hasText: address });
		await expect(mailboxRow).toBeVisible();
		await expect(domainRow.getByText("Mailboxes: 1 mailbox")).toBeVisible();

		// Expand the mailbox: aliases, members and snapshots live under it.
		await mailboxRow.locator("button").first().click();
		await expect(mailboxRow.getByText("No aliases yet.")).toBeVisible();

		const alias = `support@${domain}`;
		await mailboxRow.getByLabel("Alias local part").fill("support");
		await mailboxRow.getByLabel("Alias domain").selectOption(domain);
		await mailboxRow.getByRole("button", { name: "Add alias" }).click();
		await expect(toast(page, `Added alias ${alias}.`)).toBeVisible();

		// An alias keeps its own display name; blurring the field saves it.
		const aliasName = mailboxRow.getByLabel(`Display name for ${alias}`);
		await aliasName.fill("Support Team");
		await aliasName.press("Enter");
		await expect(toast(page, `Updated the name for ${alias}.`)).toBeVisible();
		await expect(mailboxRow.getByRole("listitem").filter({ hasText: alias })).toContainText("Support Team");

		// Add a member, then remove them again.
		await mailboxRow.getByLabel("Email to add").fill(member);
		await mailboxRow.getByRole("button", { name: "Add", exact: true }).click();
		const memberRow = mailboxRow.getByRole("listitem").filter({ hasText: member });
		await expect(memberRow).toBeVisible();
		await memberRow.getByRole("button", { name: `Remove ${member}` }).click();
		await expect(memberRow).toBeHidden();

		// Snapshots: the list renders, and a new snapshot appears in it.
		await expect(mailboxRow.getByText(/Point-in-time snapshots/)).toBeVisible();
		await mailboxRow.getByRole("button", { name: "Back up now" }).click();
		await expect(toast(page, "Snapshot queued.")).toBeVisible();
		await expect(mailboxRow.getByText(/manual · (Queued|Running|Done)/)).toBeVisible({ timeout: 20_000 });

		// The activity log records the changes on this page.
		const activity = page.locator("section").filter({ has: page.getByRole("heading", { name: "Activity log", exact: true }) });
		await expect(activity.getByRole("heading", { name: "Activity log", exact: true })).toBeVisible();
		await expect(activity.getByRole("listitem").filter({ hasText: domain }).first()).toBeVisible();
		await expect(activity.getByRole("listitem").filter({ hasText: "Added a domain" }).first()).toBeVisible();
		await expect(activity.getByRole("listitem").filter({ hasText: "Created a mailbox" }).first()).toBeVisible();
	} finally {
		const mailboxes = await (await request.get("/api/admin/mailboxes")).json().catch(() => []);
		const created = mailboxes.find((m: { address: string }) => m.address === address);
		if (created) await request.delete(`/api/admin/mailboxes/${created.id}`).catch(() => null);
		await request.delete(`/api/admin/domains/${domain}`).catch(() => null);
	}
});
