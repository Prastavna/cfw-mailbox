/** HTML bodies larger than this go to R2 instead of the mailbox database (rows are capped at 2 MB). */
export const INLINE_HTML_LIMIT = 256 * 1024;
/** Plain text kept in the database for display and search; the full body stays in the raw message. */
export const TEXT_LIMIT = 256 * 1024;

/** Where a message's blobs live in R2. */
export function messageKeys(mailboxId: string, messageId: string) {
	const base = `mailboxes/${mailboxId}/messages/${messageId}`;
	return {
		raw: `${base}/raw.eml`,
		html: `${base}/body.html`,
		attachment: (attachmentId: string) => `${base}/attachments/${attachmentId}`,
	};
}

/** A filename the browser may send for an import: one path segment, no control characters. */
export function isSafeImportFilename(name: string): boolean {
	return name.length > 0 && name.length <= 200 && name !== "." && name !== ".." && !/[/\\\u0000-\u001f]/.test(name);
}

/** Where an import's uploaded file lives in R2, outside the message tree. */
export function importKey(mailboxId: string, importId: string, filename: string): string {
	const name = isSafeImportFilename(filename) ? filename : "import";
	return `imports/${mailboxId}/${importId}/${name}`;
}
