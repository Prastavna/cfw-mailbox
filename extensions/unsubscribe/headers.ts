/**
 * List-Unsubscribe (RFC 2369) and List-Unsubscribe-Post (RFC 8058), read from a
 * raw message. The extension never trusts a URL from the client: it parses the
 * message itself, then fetches that target.
 */

export interface UnsubscribeHeaders {
	listId: string | null;
	/** An https: target from List-Unsubscribe. */
	https: string | null;
	/** A mailto: target from List-Unsubscribe. */
	mailto: string | null;
	/** The sender says a POST to the https target is enough. */
	oneClick: boolean;
}

/** Header fields, unfolded, from the top of a raw RFC 5322 message. */
function headerFields(raw: string): Map<string, string> {
	const end = raw.search(/\r?\n\r?\n/);
	const block = end === -1 ? raw : raw.slice(0, end);
	const unfolded = block.replace(/\r?\n[ \t]+/g, " ");
	const fields = new Map<string, string>();
	for (const line of unfolded.split(/\r?\n/)) {
		const colon = line.indexOf(":");
		if (colon < 1) continue;
		const name = line.slice(0, colon).trim().toLowerCase();
		// The first occurrence wins, which is what mail clients use.
		if (!fields.has(name)) fields.set(name, line.slice(colon + 1).trim());
	}
	return fields;
}

export function parseUnsubscribeHeaders(raw: string): UnsubscribeHeaders {
	const fields = headerFields(raw);
	const targets = [...(fields.get("list-unsubscribe") ?? "").matchAll(/<([^>]+)>/g)].map((m) => m[1]!.trim());
	const listId = fields.get("list-id")?.match(/<([^>]+)>/)?.[1]?.trim() || fields.get("list-id")?.trim() || null;
	return {
		listId,
		https: targets.find((t) => /^https:\/\//i.test(t)) ?? null,
		mailto: targets.find((t) => /^mailto:/i.test(t)) ?? null,
		// RFC 8058: the value is "List-Unsubscribe=One-Click".
		oneClick: /list-unsubscribe\s*=\s*one-click/i.test(fields.get("list-unsubscribe-post") ?? ""),
	};
}

/**
 * Whether a sender-supplied URL is safe to fetch from the Worker: public https,
 * no credentials, no odd port, no IP literal or private-looking hostname. This
 * keeps a crafted message from turning the server into a probe of its network.
 */
export function isPublicHttpsUrl(raw: string): boolean {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return false;
	}
	if (url.protocol !== "https:" || url.username || url.password) return false;
	if (url.port && url.port !== "443") return false;
	const host = url.hostname.toLowerCase();
	if (!host.includes(".") || host.includes(":")) return false;
	if (host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
	if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
	return true;
}
