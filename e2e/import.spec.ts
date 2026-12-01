import { expect, openMailbox, test } from "./fixtures";

test("import a .eml from the Advanced page", async ({ page, mailbox }) => {
	const raw = [
		"From: Old Friend <old@example.net>",
		`To: ${mailbox.address}`,
		"Subject: An old message",
		"Date: Mon, 01 Jun 2015 10:00:00 +0000",
		"Message-ID: <e2e-import-1@example.net>",
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"Found this in the archive.",
		"",
	].join("\r\n");

	await page.goto(`/mail/${mailbox.id}/advanced`);
	await page.getByLabel("Choose a mail file to import").setInputFiles({
		name: "archive.eml",
		mimeType: "message/rfc822",
		buffer: Buffer.from(raw),
	});

	// The job runs in the mailbox's alarm; polling picks up the finished counts.
	await expect(page.getByText(/1 imported/)).toBeVisible({ timeout: 40_000 });

	await openMailbox(page, mailbox, "inbox");
	await expect(page.getByRole("listitem").filter({ hasText: "An old message" })).toBeVisible();
});
