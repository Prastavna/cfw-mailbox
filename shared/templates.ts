import type { EmailAddress, SavedContact } from "./api";

/** What a template body can ask for. Written as {{name}}, {{first}}, {{email}}, {{company}}. */
export const TEMPLATE_PLACEHOLDERS = ["name", "first", "email", "company"] as const;

export type TemplatePlaceholder = (typeof TEMPLATE_PLACEHOLDERS)[number];

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The values a template is filled with, before HTML escaping: the first recipient,
 * and their address-book entry when there is one. With no name anywhere it uses
 * the part of the address before the @, which is still better than leaving a hole.
 */
export function templateValues(recipient: EmailAddress | undefined, contact: Pick<SavedContact, "name" | "company"> | null): Record<TemplatePlaceholder, string> {
	const local = recipient?.address.split("@")[0] ?? "";
	const name = contact?.name.trim() || recipient?.name.trim() || local;
	return {
		name,
		first: name.split(/\s+/)[0] ?? "",
		email: recipient?.address ?? "",
		company: contact?.company.trim() ?? "",
	};
}

/** Replaces the known placeholders and leaves anything else alone, so a typo is visible. */
export function fillTemplate(html: string, values: Record<TemplatePlaceholder, string>): string {
	return html.replace(/{{\s*(name|first|email|company)\s*}}/gi, (_, key: string) => escapeHtml(values[key.toLowerCase() as TemplatePlaceholder]));
}
