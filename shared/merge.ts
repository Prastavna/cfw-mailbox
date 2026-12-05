/**
 * Personalized mail: the placeholders a mail-merge template may use, and the
 * values one recipient gets. Shared by the composer's preview and the mailbox
 * that actually builds each message.
 */

export interface MergePerson {
	name: string;
	address: string;
	company?: string;
}

/** `{{name}}`, `{{first}}`, `{{email}}` and `{{company}}`, case-insensitively. */
export function mergeFields(person: MergePerson): Record<string, string> {
	const address = person.address;
	const name = person.name.trim();
	const first = (name || address.split("@")[0] || "").split(/\s+/)[0] ?? "";
	return {
		name: name || address.split("@")[0] || address,
		first,
		email: address,
		company: person.company?.trim() ?? "",
	};
}

export function renderMergeTemplate(template: string, person: MergePerson): string {
	const values = mergeFields(person);
	return template.replace(/\{\{\s*(name|first|email|company)\s*\}\}/gi, (_, key: string) => values[key.toLowerCase()] ?? "");
}

export function escapeMergeHtml(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** HTML templates get escaped values, so a contact name can't inject markup. */
export function renderMergeHtml(template: string, person: MergePerson): string {
	const values = mergeFields(person);
	return template.replace(/\{\{\s*(name|first|email|company)\s*\}\}/gi, (_, key: string) =>
		escapeMergeHtml(values[key.toLowerCase()] ?? ""),
	);
}
