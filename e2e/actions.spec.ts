import { deliver, expect, openMailbox, openMoreFolders, row, sidebar, test, toast } from "./fixtures";

test("archive with undo, star, labels, Trash and delete forever", async ({ page, request, mailbox }) => {
	for (const subject of ["Alpha report", "Bravo notes", "Charlie invoice"]) await deliver(request, mailbox, { subject, text: subject });
	await openMailbox(page, mailbox);

	await row(page, "Alpha report").getByRole("checkbox").click();
	await page.getByRole("button", { name: "Archive" }).first().click();
	await expect(row(page, "Alpha report")).toBeHidden();
	await toast(page, "Conversation archived.").getByRole("button", { name: "Undo" }).click();
	await expect(row(page, "Alpha report")).toBeVisible();

	await row(page, "Bravo notes").getByRole("button", { name: "Not starred" }).click();
	await sidebar(page).getByRole("link", { name: "Starred" }).click();
	await expect(row(page, "Bravo notes")).toBeVisible();
	await sidebar(page).getByRole("link", { name: /^Inbox/ }).click();

	await sidebar(page).getByRole("button", { name: "Create new label" }).click();
	await page.getByLabel("Label name").fill("Receipts");
	await page.getByRole("button", { name: "Create" }).click();
	await expect(sidebar(page).getByRole("link", { name: "Receipts" })).toBeVisible();

	// The Labels section folds away, and back, from its heading.
	const labelsToggle = sidebar(page).getByRole("button", { name: "Labels" });
	await labelsToggle.click();
	await expect(sidebar(page).getByRole("link", { name: "Receipts" })).toBeHidden();
	await labelsToggle.click();
	await expect(sidebar(page).getByRole("link", { name: "Receipts" })).toBeVisible();

	await row(page, "Charlie invoice").getByRole("checkbox").click();
	await page.getByRole("main").getByRole("button", { name: "Labels" }).click();
	await page.getByRole("menuitemcheckbox", { name: "Receipts" }).click();
	await page.keyboard.press("Escape");
	await expect(row(page, "Charlie invoice")).toContainText("Receipts");
	await sidebar(page).getByRole("link", { name: "Receipts" }).click();
	await expect(row(page, "Charlie invoice")).toBeVisible();

	await row(page, "Charlie invoice").getByRole("checkbox").click();
	await page.getByRole("button", { name: "Delete" }).first().click();
	await expect(row(page, "Charlie invoice")).toBeHidden();
	await openMoreFolders(page);
	await sidebar(page).getByRole("link", { name: "Trash" }).click();
	await row(page, "Charlie invoice").getByRole("checkbox").click();
	await page.getByRole("button", { name: "Delete forever" }).first().click();
	await page.getByRole("dialog").getByRole("button", { name: "Delete forever" }).click();
	await expect(page.getByText("No conversations in Trash.")).toBeVisible();
});

test("report spam and move back", async ({ page, request, mailbox }) => {
	await deliver(request, mailbox, { subject: "Cheap watches", text: "buy now" });
	await openMailbox(page, mailbox);
	await row(page, "Cheap watches").getByRole("checkbox").click();
	await page.getByRole("button", { name: "Report spam" }).click();
	await expect(row(page, "Cheap watches")).toBeHidden();
	await openMoreFolders(page);
	await sidebar(page).getByRole("link", { name: /^Spam/ }).click();
	await row(page, "Cheap watches").getByRole("checkbox").click();
	await page.getByRole("button", { name: "Not spam" }).click();
	await sidebar(page).getByRole("link", { name: /^Inbox/ }).click();
	await expect(row(page, "Cheap watches")).toBeVisible();
});

test("nested labels roll up counts and move with their parent", async ({ page, request, mailbox }) => {
	for (const subject of ["Design brief", "Budget sheet"]) await deliver(request, mailbox, { subject, text: subject });
	await openMailbox(page, mailbox);

	await sidebar(page).getByRole("button", { name: "Create new label" }).click();
	const dialog = page.getByRole("dialog", { name: "New label" });
	await expect(dialog.getByText("Use / to nest a label")).toBeVisible();
	await dialog.getByLabel("Label name").fill("Work/Clients");
	await dialog.getByRole("button", { name: "Create" }).click();
	await expect(sidebar(page).getByRole("link", { name: "Work", exact: true })).toBeVisible();
	await expect(sidebar(page).getByRole("link", { name: "Work/Clients" })).toBeVisible();

	// The parent shows the child's unread count.
	await row(page, "Design brief").getByRole("checkbox").click();
	await page.getByRole("main").getByRole("button", { name: "Labels" }).click();
	await page.getByRole("menuitemcheckbox", { name: "Work/Clients" }).click();
	await page.keyboard.press("Escape");
	await expect(sidebar(page).getByRole("link", { name: "Work", exact: true })).toContainText("1");
	await sidebar(page).getByRole("link", { name: "Work/Clients" }).click();
	await expect(row(page, "Design brief")).toBeVisible();
	await expect(row(page, "Budget sheet")).toBeHidden();

	// Renaming the parent renames the child too.
	await sidebar(page).getByRole("button", { name: "Options for Work", exact: true }).click();
	await page.getByRole("menuitem", { name: "Edit" }).click();
	const edit = page.getByRole("dialog", { name: "Edit label" });
	await edit.getByLabel("Label name").fill("Job");
	await edit.getByRole("button", { name: "Save" }).click();
	await expect(sidebar(page).getByRole("link", { name: "Job/Clients" })).toBeVisible();
	await expect(sidebar(page).getByRole("link", { name: /^Work/ })).toHaveCount(0);

	// Deleting the parent removes the subtree but keeps the mail.
	await sidebar(page).getByRole("button", { name: "Options for Job", exact: true }).click();
	await page.getByRole("menuitem", { name: "Remove label" }).click();
	const confirm = page.getByRole("dialog", { name: 'Remove "Job"?' });
	await expect(confirm).toContainText("1 nested label");
	await confirm.getByRole("button", { name: "Remove" }).click();
	await expect(sidebar(page).getByRole("link", { name: /^Job/ })).toHaveCount(0);
	await sidebar(page).getByRole("link", { name: /^Inbox/ }).click();
	await expect(row(page, "Design brief")).toBeVisible();
});
