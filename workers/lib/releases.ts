import { APP_VERSION, parseVersion } from "../../shared/version";

/**
 * Reading the latest published release.
 *
 * This reads the repository's release Atom feed rather than the REST API: the
 * API's unauthenticated budget is 60 requests an hour per IP, and Cloudflare's
 * shared Worker egress addresses use it up. The feed carries the same tag,
 * date, notes and advisory marker without that budget.
 *
 * This is the only outbound request the app makes for itself, and it is only
 * made when an administrator opens the app with a cold cache. Nothing about
 * the deployment is sent except the running version in the User-Agent.
 */

export const RELEASE_URL = "https://github.com/Prastavna/cfw-mailbox/releases.atom";

/** Only links under this prefix are ever shown, whatever the feed answers. */
const RELEASE_PAGE_PREFIX = "https://github.com/Prastavna/cfw-mailbox/releases/";

/**
 * Invisible on GitHub, but lets a release say "this one matters" without a
 * second field to parse. GitHub strips HTML comments from rendered release
 * notes, so the marker is a plain token carried inside an empty anchor, which
 * survives into the feed. The server looks for it anywhere in the body.
 */
const ADVISORY_MARKER = "cfw-mailbox:security";

/** A release's notes are a few KiB; anything larger is not something to parse. */
const MAX_RELEASE_BYTES = 64 * 1024;
const NOTES_MAX = 400;

export interface Release {
	/** Normalized, without a leading `v`. */
	version: string;
	url: string | null;
	publishedAt: number | null;
	notes: string | null;
	advisory: boolean;
}

export interface ReleaseCheck {
	/** GitHub answered with something usable, including "no release yet". */
	ok: boolean;
	release: Release | null;
	/** The request itself failed: network, timeout, or an unreadable answer. */
	unreachable: boolean;
}

/** Tests replace `send`, so no test ever makes a real network request. */
export const releaseTransport = {
	send: (url: string, init: RequestInit): Promise<Response> => fetch(url, init),
};

/**
 * The newest final release. An empty feed means the repository tracks this
 * repository but has published no release yet, which is not a failure.
 */
export async function fetchLatestRelease(): Promise<ReleaseCheck> {
	try {
		const res = await releaseTransport.send(RELEASE_URL, {
			// github.com is the only host this should talk to; never follow a redirect.
			redirect: "manual",
			signal: AbortSignal.timeout(5000),
			headers: {
				accept: "application/atom+xml",
				// GitHub requires a User-Agent; the version is the only thing this sends.
				"user-agent": `cfw-mailbox/${APP_VERSION}`,
			},
		});
		if (res.status === 404) return { ok: true, release: null, unreachable: false };
		if (!res.ok) return { ok: false, release: null, unreachable: true };
		const text = (await res.text()).slice(0, MAX_RELEASE_BYTES);
		// A feed with no entries means no release has been published, not a failure.
		if (!/<entry\b/.test(text)) {
			return /<feed\b/.test(text)
				? { ok: true, release: null, unreachable: false }
				: { ok: false, release: null, unreachable: true };
		}
		const release = parseAtom(text);
		if (release) return { ok: true, release, unreachable: false };
		// A feed with entries but only prereleases has no final release to offer,
		// which is a checked answer. An entry with no readable version is not.
		return hasVersionEntry(text)
			? { ok: true, release: null, unreachable: false }
			: { ok: false, release: null, unreachable: true };
	} catch {
		return { ok: false, release: null, unreachable: true };
	}
}

/** Every `<entry>` body in the release feed. */
function entries(text: string): string[] {
	return [...text.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/g)].map((match) => match[1] ?? "");
}

/** The tag text (`v1.2.3`) from an entry's `id`, or null when it is not a version. */
function entryTag(entry: string): string | null {
	const id = tagText(entry, "id");
	const tagged = id.slice(id.lastIndexOf("/") + 1);
	return parseVersion(tagged) ? tagged : null;
}

/** Whether any entry names a readable version, final or not. */
function hasVersionEntry(text: string): boolean {
	return entries(text).some((entry) => entryTag(entry) !== null);
}

/**
 * The newest final release in a feed.
 *
 * GitHub lists releases newest first, and a prerelease can sit above the final
 * release it precedes. Scan every entry, skip prereleases and unreadable tags,
 * and keep the highest final version. Exported so a test can pin the shape we
 * accept.
 */
export function parseAtom(text: string): Release | null {
	let newest: Release | null = null;
	for (const entry of entries(text)) {
		const release = parseEntry(entry);
		if (!release) continue;
		const parsed = parseVersion(release.version);
		if (!parsed || parsed.prerelease !== null) continue;
		if (!newest || isHigher(release.version, newest.version)) newest = release;
	}
	return newest;
}

/** Whether `a` is a later final version than `b`. Both must parse. */
function isHigher(a: string, b: string): boolean {
	const left = parseVersion(a);
	const right = parseVersion(b);
	if (!left || !right) return false;
	if (left.major !== right.major) return left.major > right.major;
	if (left.minor !== right.minor) return left.minor > right.minor;
	return left.patch > right.patch;
}

/** Validates one Atom entry and turns it into a release. */
function parseEntry(entry: string): Release | null {
	const tagged = entryTag(entry);
	if (!tagged) return null;
	const link = (entry.match(/<link\b[^>]*>/g) ?? [])
		.map((tag) => /<link\b([^>]*)>/.exec(tag)?.[1] ?? "")
		.find((attrs) => /\brel="alternate"/.test(attrs));
	const href = link ? attribute(link, "href") : null;
	const updated = tagText(entry, "updated");
	const published = Date.parse(updated);
	const html = decodeXml(/<content\b[^>]*>([\s\S]*?)<\/content>/.exec(entry)?.[1] ?? "");
	const url = href === null ? null : decodeXml(href);
	return {
		version: tagged.replace(/^v/, ""),
		url: url?.startsWith(RELEASE_PAGE_PREFIX) ? url : null,
		publishedAt: Number.isFinite(published) ? published : null,
		notes: summarize(html),
		advisory: html.includes(ADVISORY_MARKER),
	};
}

/** The text of the first `<name>` element in an Atom entry. */
function tagText(entry: string, name: string): string {
	const text = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`).exec(entry)?.[1] ?? "";
	return decodeXml(text).trim();
}

/** One attribute's value from an already-extracted tag. */
function attribute(attrs: string, name: string): string | null {
	return new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1] ?? null;
}

const XML_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
};

/** Decodes the XML entities GitHub uses in a feed, including numeric ones. */
function decodeXml(text: string): string {
	return text.replace(/&(#x?[0-9a-fA-F]+|[a-z]+);/g, (whole, entity: string) => {
		if (entity.startsWith("#")) {
			const hex = entity[1] === "x" || entity[1] === "X";
			const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
			return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
		}
		return XML_ENTITIES[entity.toLowerCase()] ?? whole;
	});
}

/** The start of the notes as one plain-text line, which is all the panel needs. */
function summarize(html: string): string | null {
	// Decode first: an escaped tag (`&lt;script&gt;`) would otherwise only turn
	// into markup after the tag stripping had already run.
	let text = decodeXml(html);
	// Removing a sequence can reintroduce it (`<scr<script>ipt>` leaves
	// `<script>`), so keep stripping until the text stops changing.
	let previous: string;
	do {
		previous = text;
		text = text
			.replace(/<!--[\s\S]*?-->/g, " ")
			.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ")
			.replace(/<br\s*\/?>/gi, " ")
			.replace(/<\/?(p|div|li|ul|ol|h[1-6]|blockquote|pre|tr|td|th|table)\b[^>]*>/gi, " ")
			.replace(/<[^>]*>/g, "");
	} while (text !== previous);
	// Notes are text, never markup: no tag opener may survive the passes above.
	text = text.replace(/[<>]/g, " ");
	const cleaned = text.replace(/\s+/g, " ").trim();
	if (!cleaned) return null;
	return cleaned.length > NOTES_MAX ? `${cleaned.slice(0, NOTES_MAX - 1).trimEnd()}…` : cleaned;
}
