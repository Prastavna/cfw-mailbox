import { expect, openMailbox, row, sidebar, test, toast } from "./fixtures";

// Open Tracking settings belong to the single dev user, so keep these in order.
test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ request }) => {
	await request.put("/api/extensions/tracking", { data: { enabled: false, trackByDefault: false } });
});

test.afterAll(async ({ request }) => {
	await request.put("/api/extensions/tracking", { data: { enabled: false, trackByDefault: false } });
});

test("enable Open Tracking from the extensions menu", async ({ page, mailbox }) => {
	await openMailbox(page, mailbox);
	await page.getByRole("button", { name: "Extensions" }).click();
	const tile = page.getByRole("button", { name: /Open Tracking/ });
	await expect(tile).toContainText("Off");
	await tile.click();

	const dialog = page.getByRole("dialog", { name: "Open Tracking" });
	await dialog.getByRole("switch", { name: "Turn on Open Tracking" }).click();
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(toast(page, "Open Tracking is on.")).toBeVisible();

	await page.getByRole("button", { name: "Extensions" }).click();
	await expect(page.getByRole("button", { name: /Open Tracking/ })).toContainText("On");
});

test("send a tracked message and see its status in the conversation", async ({ page, request, mailbox }) => {
	await request.put("/api/extensions/tracking", { data: { enabled: true, trackByDefault: false } });
	await openMailbox(page, mailbox);

	await page.getByRole("button", { name: "Compose" }).click();
	const compose = page.getByRole("dialog", { name: "New Message" });
	await compose.getByLabel("To recipients").fill("Bob <bob@example.net>");
	await compose.getByLabel("Subject").fill("Tracked hello");
	const tracking = page.getByRole("button", { name: "Track opens" });
	await expect(tracking).toBeVisible();
	await tracking.click();
	await expect(page.getByRole("button", { name: "Tracking opens" })).toHaveAttribute("aria-pressed", "true");

	const window = page.getByRole("dialog", { name: "Tracked hello" });
	await window.getByRole("textbox", { name: "Message body" }).click();
	await page.keyboard.type("Hello from the tracking test.");
	await window.getByRole("button", { name: "Send", exact: true }).click();
	await expect(window).toBeHidden({ timeout: 20_000 });

	await sidebar(page).getByRole("link", { name: "Sent" }).click();
	await row(page, "Tracked hello").getByRole("link").click();
	await expect(page.getByText("Tracking on · no open recorded yet")).toBeVisible({ timeout: 20_000 });
});

test("track new messages by default", async ({ page, request, mailbox }) => {
	await request.put("/api/extensions/tracking", { data: { enabled: true, trackByDefault: true } });
	await openMailbox(page, mailbox);

	await page.getByRole("button", { name: "Compose" }).click();
	await expect(page.getByRole("dialog", { name: "New Message" }).getByRole("button", { name: "Tracking opens" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
});

test("tracking by default survives the first autosave", async ({ page, request, mailbox }) => {
	await request.put("/api/extensions/tracking", { data: { enabled: true, trackByDefault: true } });
	await openMailbox(page, mailbox);

	await page.getByRole("button", { name: "Compose" }).click();
	const compose = page.getByRole("dialog", { name: "New Message" });
	await expect(compose.getByRole("button", { name: "Tracking opens" })).toHaveAttribute("aria-pressed", "true");

	await compose.getByLabel("To recipients").fill("Bob <bob@example.net>");
	await compose.getByLabel("Subject").fill("Still tracked");
	const window = page.getByRole("dialog", { name: "Still tracked" });
	await window.getByRole("textbox", { name: "Message body" }).click();
	await page.keyboard.type("The autosave must keep this tracked.");
	await expect(window.getByText("Draft saved")).toBeVisible({ timeout: 10_000 });

	// Creating the draft must not turn the default-off (regression).
	await page.waitForTimeout(1000);
	await expect(window.getByRole("button", { name: "Tracking opens" })).toHaveAttribute("aria-pressed", "true");
});

test("the default switch is disabled until the tracking setting is known", async ({ page, request, mailbox }) => {
	await request.put("/api/extensions/tracking", { data: { enabled: true, trackByDefault: true } });

	let release: () => void = () => {};
	const settingsArrived = new Promise<void>((resolve) => (release = resolve));
	await page.route("**/api/extensions/tracking", async (route) => {
		if (route.request().method() === "GET") await settingsArrived;
		await route.continue();
	});

	await openMailbox(page, mailbox);
	await page.getByRole("button", { name: "Compose" }).click();
	const compose = page.getByRole("dialog", { name: "New Message" });
	const pending = compose.getByRole("button", { name: "Track opens" });

	// The default is unknown, so the switch must not present itself as off.
	await expect(pending).toBeVisible();
	await expect(pending).toBeDisabled();

	release();
	await expect(compose.getByRole("button", { name: "Tracking opens" })).toBeEnabled();
});

test("has no composer switch when the extension is off", async ({ page, mailbox }) => {
	await openMailbox(page, mailbox);
	await page.getByRole("button", { name: "Compose" }).click();
	await expect(page.getByRole("dialog", { name: "New Message" }).getByRole("button", { name: "Track opens" })).toBeHidden();
});
