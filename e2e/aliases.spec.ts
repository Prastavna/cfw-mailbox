import { expect, test, toast } from "./fixtures";

/** Admin creates an alias and a catch-all; the composer then sends from the alias. */
test("aliases, catch-all, and sending from an alias", async ({ page, request, mailbox }) => {
	const alias = `alias-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`;
	const local = alias.split("@")[0]!;

	await page.goto("/admin");
	const domainsSection = page.locator("section").filter({ has: page.getByRole("heading", { name: "Domains", exact: true }) });
	const mailboxesSection = page.locator("section").filter({ has: page.getByRole("heading", { name: "Mailboxes", exact: true }) });
	const mailboxRow = mailboxesSection.getByRole("listitem").filter({ hasText: mailbox.address });
	await mailboxRow.locator("button").first().click();
	await page.getByLabel("Alias local part").fill(local);
	await page.getByLabel("Alias domain").selectOption(mailbox.domain);
	await page.getByRole("button", { name: "Add alias" }).click();
	await expect(page.getByText(alias, { exact: true })).toBeVisible();

	// A catch-all on the domain, so unknown addresses land in the test mailbox.
	const domainRow = domainsSection.getByRole("listitem").filter({ hasText: mailbox.domain });
	await domainRow.getByLabel(`Catch-all for ${mailbox.domain}`).selectOption({ label: mailbox.address });
	await expect(toast(page, `Catch-all for ${mailbox.domain} updated.`)).toBeVisible();

	await page.goto(`/mail/${mailbox.id}/inbox`);
	await page.getByRole("button", { name: "Compose" }).click();
	const compose = page.getByRole("dialog", { name: "New Message" });
	await compose.getByLabel("From address").selectOption(alias);
	await compose.getByLabel("To recipients").fill("Bob <bob@example.test>");
	await compose.getByLabel("Subject").fill("From an alias");

	const window = page.getByRole("dialog", { name: "From an alias" });
	await window.getByRole("textbox", { name: "Message body" }).click();
	await page.keyboard.type("Sent from an alias.");
	await window.getByRole("button", { name: "Send", exact: true }).click();
	await expect(window).toBeHidden({ timeout: 20_000 });

	const sent = await (await request.get(`/api/mailboxes/${mailbox.id}/threads?label=SENT`)).json();
	const thread = sent.threads.find((t: { subject: string }) => t.subject === "From an alias");
	expect(thread, "the message is in Sent").toBeTruthy();
	const detail = await (await request.get(`/api/mailboxes/${mailbox.id}/threads/${thread.id}`)).json();
	expect(detail.messages.at(-1).from.address).toBe(alias);
});

/** An alias's own signature and Reply-To, and the default identity for new mail. */
test("gives an alias its own signature, Reply-To and default From", async ({ page, request, mailbox }) => {
	const alias = `identity-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`;
	expect(
		(
			await request.post("/api/admin/aliases", {
				data: { address: alias, mailboxId: mailbox.id, displayName: "Billing Team" },
			})
		).status(),
	).toBe(201);

	await page.goto(`/mail/${mailbox.id}/settings`);
	const main = page.getByRole("main");
	await expect(main.getByRole("heading", { name: "Alias identities" })).toBeVisible();
	await main.getByLabel("Signature", { exact: true }).fill("Mailbox signature");
	await main.getByLabel("New messages start from").selectOption(alias);
	await main.getByLabel(`Signature for ${alias}`).selectOption("custom");
	await main.getByLabel(`Custom signature for ${alias}`).fill("Billing signature");
	await main.getByLabel(`Reply-To for ${alias}`).fill("accounts@example.test");
	await main.getByRole("button", { name: "Save changes" }).click();
	await expect(toast(page, "Settings saved.")).toBeVisible();
	const saved = await (await request.get(`/api/mailboxes/${mailbox.id}/settings`)).json();
	expect(saved.defaultFrom).toBe(alias);
	expect(saved.aliasIdentities[alias]).toEqual({ signature: "Billing signature", replyTo: "accounts@example.test" });

	await page.goto(`/mail/${mailbox.id}/inbox`);
	await page.getByRole("button", { name: "Compose" }).click();
	const compose = page.getByRole("dialog", { name: "New Message" });
	await expect(compose.getByLabel("From address")).toHaveValue(alias);
	const body = compose.getByRole("textbox", { name: "Message body" });
	await expect(body).toContainText("Billing signature");

	// Switching From before writing follows the other identity's signature.
	await compose.getByLabel("From address").selectOption(mailbox.address);
	await expect(body).toContainText("Mailbox signature");
	await compose.getByLabel("From address").selectOption(alias);
	await expect(body).toContainText("Billing signature");

	await compose.getByLabel("To recipients").fill("Bob <bob@example.test>");
	await compose.getByLabel("Subject").fill("Alias identity");
	const window = page.getByRole("dialog", { name: "Alias identity" });
	await window.getByRole("button", { name: "Send", exact: true }).click();
	await expect(window).toBeHidden({ timeout: 20_000 });

	const sent = await (await request.get(`/api/mailboxes/${mailbox.id}/threads?label=SENT`)).json();
	const thread = sent.threads.find((t: { subject: string }) => t.subject === "Alias identity");
	expect(thread, "the message is in Sent").toBeTruthy();
	const detail = await (await request.get(`/api/mailboxes/${mailbox.id}/threads/${thread.id}`)).json();
	expect(detail.messages.at(-1).from.address).toBe(alias);
	expect(detail.messages.at(-1).replyTo).toEqual([{ name: "", address: "accounts@example.test" }]);
	expect(detail.messages.at(-1).html).toContain("Billing signature");
});
