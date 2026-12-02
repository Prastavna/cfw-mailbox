import { deliver, expect, openMailbox, row, sidebar, test } from "./fixtures";

test("secondary folders wait under More", async ({ page, mailbox }) => {
	await openMailbox(page, mailbox);
	const nav = sidebar(page);

	await expect(nav.getByRole("link", { name: /^Trash/ })).toBeHidden();
	await nav.getByRole("button", { name: "More folders" }).click();
	await expect(nav.getByRole("link", { name: /^Trash/ })).toBeVisible();
	await expect(nav.getByRole("link", { name: /^Spam/ })).toBeVisible();
});

test("read a conversation beside or below the list in split view", async ({ page, request, mailbox }) => {
	await deliver(request, mailbox, { subject: "Split me", text: "A message to read in the pane." });
	await openMailbox(page, mailbox);

	const list = page.getByRole("list", { name: "Inbox conversations" });
	await page.getByRole("button", { name: "Split view" }).click();
	await page.getByRole("menuitemradio", { name: "Vertical split" }).click();

	await row(page, "Split me").getByRole("link").click();
	await expect(page.getByRole("heading", { name: "Split me" })).toBeVisible();
	await expect(list).toBeVisible();

	// Horizontal split stacks the list above the conversation, still both on screen.
	await page.getByRole("button", { name: "Split view" }).click();
	await page.getByRole("menuitemradio", { name: "Horizontal split" }).click();
	await expect(list).toBeVisible();
	await expect(page.getByRole("heading", { name: "Split me" })).toBeVisible();

	// The choice survives a reload.
	await page.reload();
	await expect(page.getByRole("heading", { name: "Split me" })).toBeVisible();
	await expect(list).toBeVisible();

	// "No split" puts the conversation back on its own screen.
	await page.getByRole("button", { name: "Split view" }).click();
	await page.getByRole("menuitemradio", { name: "No split" }).click();
	await expect(list).toBeHidden();
	await expect(page.getByRole("heading", { name: "Split me" })).toBeVisible();
});

test("drag the split divider, clamped to its limits and remembered", async ({ page, request, mailbox }) => {
	await deliver(request, mailbox, { subject: "Resize me", text: "Drag the divider." });
	await openMailbox(page, mailbox);
	await page.getByRole("button", { name: "Split view" }).click();
	await page.getByRole("menuitemradio", { name: "Vertical split" }).click();

	const list = page.getByRole("list", { name: "Inbox conversations" });
	const divider = page.getByRole("separator", { name: "Resize conversation list" });
	const width = async () => (await list.boundingBox())!.width;
	const dragTo = async (toX: number) => {
		const box = (await divider.boundingBox())!;
		const y = box.y + box.height / 2;
		await page.mouse.move(box.x + box.width / 2, y);
		await page.mouse.down();
		await page.mouse.move(toX, y, { steps: 8 });
		await page.mouse.up();
	};

	const before = await width();
	await dragTo(1100);
	expect(await width()).toBeGreaterThan(before + 80);

	// Far left stops at the minimum, far right at the maximum.
	await dragTo(0);
	const smallest = await width();
	expect(smallest).toBeGreaterThanOrEqual(299);
	expect(smallest).toBeLessThan(340);
	await dragTo(1439);
	const largest = await width();
	expect(largest).toBeGreaterThan(500);
	expect(largest).toBeLessThanOrEqual(641);

	// Arrow keys move it a step at a time; Home and End jump to the limits.
	await divider.focus();
	await page.keyboard.press("Home");
	await expect.poll(async () => Math.round(await width())).toBe(300);
	await page.keyboard.press("End");
	await expect.poll(async () => Math.round(await width())).toBe(640);

	// The size survives a reload.
	await page.reload();
	await expect.poll(async () => Math.round(await width())).toBe(640);

	// Horizontal split stacks the panes and remembers its own size.
	await page.getByRole("button", { name: "Split view" }).click();
	await page.getByRole("menuitemradio", { name: "Horizontal split" }).click();
	const horizontalDivider = page.getByRole("separator", { name: "Resize conversation list" });
	const height = async () => (await list.boundingBox())!.height;
	const beforeHeight = await height();
	const dragDown = async (toY: number) => {
		const box = (await horizontalDivider.boundingBox())!;
		const x = box.x + box.width / 2;
		await page.mouse.move(x, box.y + box.height / 2);
		await page.mouse.down();
		await page.mouse.move(x, toY, { steps: 8 });
		await page.mouse.up();
	};
	await dragDown((await horizontalDivider.boundingBox())!.y + 140);
	expect(await height()).toBeGreaterThan(beforeHeight + 60);
	await dragDown(899);
	const tallest = await height();
	expect(tallest).toBeGreaterThan(400);
	expect(tallest).toBeLessThanOrEqual(521);
});
