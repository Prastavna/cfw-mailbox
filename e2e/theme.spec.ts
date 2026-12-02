import { expect, openMailbox, test } from "./fixtures";

test("theme switch persists and can follow the OS", async ({ page, mailbox }) => {
	await openMailbox(page, mailbox);
	const html = page.locator("html");
	const menu = page.getByRole("button", { name: "Theme" });

	// With nothing stored, follow the OS (light in the test browser).
	await expect(html).toHaveAttribute("data-theme", "system");
	await expect(html).not.toHaveClass(/\bdark\b/);

	await menu.click();
	await page.getByRole("menuitemradio", { name: "Dark" }).click();
	await expect(html).toHaveClass(/\bdark\b/);
	await expect(html).toHaveAttribute("data-theme", "dark");
	await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#111214");
	await expect.poll(() => page.evaluate(() => localStorage.getItem("cfw-mailbox:theme"))).toBe("dark");

	// The choice survives a reload: the pre-paint script applies it before React.
	await page.reload();
	await expect(html).toHaveClass(/\bdark\b/);

	// "System" tracks the OS live.
	await page.emulateMedia({ colorScheme: "light" });
	await menu.click();
	await page.getByRole("menuitemradio", { name: "System" }).click();
	await expect(html).toHaveAttribute("data-theme", "system");
	await page.emulateMedia({ colorScheme: "dark" });
	await expect(html).toHaveClass(/\bdark\b/);
	await page.emulateMedia({ colorScheme: "light" });
	await expect(html).not.toHaveClass(/\bdark\b/);

	// An explicit choice wins over the OS.
	await page.emulateMedia({ colorScheme: "dark" });
	await menu.click();
	await page.getByRole("menuitemradio", { name: "Light" }).click();
	await expect(html).toHaveAttribute("data-theme", "light");
	await expect(html).not.toHaveClass(/\bdark\b/);
	await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#f6f8fc");
});
