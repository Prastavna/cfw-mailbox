import { readFileSync } from "node:fs";
import { deliver, expect, openMailbox, row, test } from "./fixtures";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const PDF = Buffer.from("%PDF-1.4\n%%EOF\n");
const NOTES = "Packing list:\n- boots\n- map\n";

test("preview safe attachments, leave HTML as a download, and download them all as a ZIP", async ({ page, request, mailbox }) => {
	await deliver(request, mailbox, {
		subject: "Trip files",
		text: "Everything is attached.",
		attachments: [
			{ filename: "photo.png", mimeType: "image/png", content: PNG },
			{ filename: "notes.txt", mimeType: "text/plain", content: Buffer.from(NOTES) },
			{ filename: "plan.pdf", mimeType: "application/pdf", content: PDF },
			{ filename: "page.html", mimeType: "text/html", content: Buffer.from("<p>not inline</p>") },
		],
	});
	await openMailbox(page, mailbox);
	await row(page, "Trip files").getByRole("link").click();

	const attachments = page.getByRole("region", { name: "Attachments" });
	await expect(attachments.getByText("4 attachments")).toBeVisible();

	// Text is fetched and shown in the dialog.
	await attachments.getByRole("button", { name: "Preview notes.txt" }).click();
	const text = page.getByRole("dialog", { name: "notes.txt" });
	await expect(text.locator("pre")).toHaveText(NOTES);
	await text.getByRole("button", { name: "Close" }).click();
	await expect(text).toBeHidden();

	// Images are shown from the preview endpoint.
	await attachments.getByRole("button", { name: "Preview photo.png" }).click();
	const image = page.getByRole("dialog", { name: "photo.png" });
	await expect(image.getByRole("img", { name: "photo.png" })).toBeVisible();
	await image.getByRole("button", { name: "Close" }).click();
	await expect(image).toBeHidden();

	// PDFs open in a same-origin frame.
	await attachments.getByRole("button", { name: "Preview plan.pdf" }).click();
	const pdf = page.getByRole("dialog", { name: "plan.pdf" });
	await expect(pdf.locator('iframe[title="plan.pdf"]')).toBeVisible();
	await pdf.getByRole("button", { name: "Close" }).click();
	await expect(pdf).toBeHidden();

	// HTML is never opened inline; the card itself is a download.
	await expect(attachments.getByRole("button", { name: "Preview page.html" })).toHaveCount(0);
	await expect(attachments.getByRole("link", { name: /^page\.html/ })).toBeVisible();

	const download = page.waitForEvent("download");
	await attachments.getByRole("link", { name: "Download all" }).click();
	const file = await download;
	expect(file.suggestedFilename()).toBe("attachments.zip");
	const zip = readFileSync((await file.path())!);
	// The writer stores files uncompressed, so names are readable in the archive.
	for (const name of ["photo.png", "notes.txt", "plan.pdf", "page.html"]) expect(zip.includes(Buffer.from(name)), name).toBe(true);
	expect(zip.includes(Buffer.from(NOTES))).toBe(true);
	expect(zip.subarray(0, 2).toString()).toBe("PK");
});
