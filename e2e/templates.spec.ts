import { expect, openMailbox, sidebar, test, toast } from "./fixtures";

// Templates belong to the single dev user, so these tests share them and run in order.
test.describe.configure({ mode: "serial" });

const example = {
	id: "e2e-template",
	name: "Meeting follow-up",
	subject: "Thanks for your time",
	html: "<p>Hi {{first}}, thanks again for the call.</p>",
};

test.beforeEach(async ({ request }) => {
	await request.put("/api/extensions/templates", { data: { enabled: false, templates: [] } });
});

test.afterAll(async ({ request }) => {
	await request.put("/api/extensions/templates", { data: { enabled: false, templates: [] } });
});

test("enable Templates and write one from the sidebar page", async ({ page, mailbox }) => {
	await openMailbox(page, mailbox);
	await page.getByRole("button", { name: "Extensions" }).click();
	await page.getByRole("button", { name: /Templates/ }).click();

	const settings = page.getByRole("dialog", { name: "Templates" });
	await settings.getByRole("switch", { name: "Turn on Templates" }).click();
	await settings.getByRole("button", { name: "Save" }).click();
	await expect(toast(page, "Templates are on. They're in the sidebar.")).toBeVisible();

	await sidebar(page).getByRole("link", { name: "Templates" }).click();
	await page.getByRole("button", { name: "New template" }).first().click();

	const dialog = page.getByRole("dialog", { name: "New template" });
	await dialog.getByLabel("Name").fill("Meeting follow-up");
	await dialog.getByLabel("Subject").fill("Thanks for your time");
	await dialog.getByRole("textbox", { name: "Message body" }).click();
	await page.keyboard.type("Hi {{first}}, thanks again for the call.");
	await dialog.getByRole("button", { name: "Create" }).click();

	await expect(toast(page, "Created “Meeting follow-up”.")).toBeVisible();
	await expect(page.getByText("Meeting follow-up", { exact: true })).toBeVisible();
});

test("insert a template into a draft, with the recipient's name filled in", async ({ page, request, mailbox }) => {
	await request.put("/api/extensions/templates", { data: { enabled: true, templates: [example] } });
	await openMailbox(page, mailbox);
	await page.getByRole("button", { name: "Compose" }).click();
	const compose = page.getByRole("dialog", { name: "New Message" });
	await compose.getByLabel("To recipients").fill("Ann Lee <ann@example.test>");

	await compose.getByRole("button", { name: "Templates" }).click();
	const panel = page.getByRole("group", { name: "Templates" });
	await panel.getByRole("button", { name: /Meeting follow-up/ }).click();

	await expect(compose.getByLabel("Subject")).toHaveValue("Thanks for your time");
	await expect(compose.getByRole("textbox", { name: "Message body" })).toContainText("Hi Ann, thanks again for the call.");
});

test("save the message being written as a template", async ({ page, request, mailbox }) => {
	await request.put("/api/extensions/templates", { data: { enabled: true, templates: [example] } });
	await openMailbox(page, mailbox);
	await page.getByRole("button", { name: "Compose" }).click();
	const compose = page.getByRole("dialog", { name: "New Message" });
	await compose.getByRole("textbox", { name: "Message body" }).click();
	await page.keyboard.type("Short and sweet.");
	await compose.getByRole("button", { name: "Templates" }).click();

	const panel = page.getByRole("group", { name: "Templates" });
	await panel.getByRole("button", { name: "Save this message as a template" }).click();
	await panel.getByLabel("Template name").fill("Quick note");
	await panel.getByRole("button", { name: "Save", exact: true }).click();
	await expect(toast(page, "Saved “Quick note” as a template.")).toBeVisible();
	await expect(panel.getByRole("button", { name: /Quick note/ })).toBeVisible();
});
