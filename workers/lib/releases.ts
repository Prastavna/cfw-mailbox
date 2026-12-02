import { APP_VERSION, parseVersion } from "../../shared/version";

/**
 * Reading the latest published release.
 *
 * This is the only outbound request the app makes for itself, and it is only
 * made when an administrator opens the app with a cold cache. Nothing about
 * the deployment is sent except the running version in the User-Agent.
 */

export const RELEASE_URL = "https://api.github.com/repos/Prastavna/cfw-mailbox/releases/latest";

/** Only links under this prefix are ever shown, whatever the API answers. */
const RELEASE_PAGE_PREFIX = "https://github.com/Prastavna/cfw-mailbox/releases/";

/**
 * Invisible on GitHub, but lets a release say "this one matters" without a
 * second field to parse. The server looks for it anywhere in the body.
 */
const ADVISORY_MARKER = "<!-- cfw-mailbox:security -->";

/** A release body is a few KiB; anything larger is not something to parse. */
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
 * The latest final release. A 404 means GitHub tracks this repository but no
 * release has been published yet, which is not a failure.
 */
export async function fetchLatestRelease(): Promise<ReleaseCheck> {
	try {
		const res = await releaseTransport.send(RELEASE_URL, {
			redirect: "error",
			signal: AbortSignal.timeout(5000),
			headers: {
				accept: "application/vnd.github+json",
				// GitHub requires a User-Agent; the version is the only thing this sends.
				"user-agent": `cfw-mailbox/${APP_VERSION}`,
			},
		});
		if (res.status === 404) return { ok: true, release: null, unreachable: false };
		if (!res.ok) return { ok: false, release: null, unreachable: true };
		const release = parseRelease((await res.text()).slice(0, MAX_RELEASE_BYTES));
		// A 200 with a body we can't read is a failed check, not a quiet "up to date".
		return release ? { ok: true, release, unreachable: false } : { ok: false, release: null, unreachable: true };
	} catch {
		return { ok: false, release: null, unreachable: true };
	}
}

/** Validates one release payload. Exported so a test can pin the shape we accept. */
export function parseRelease(text: string): Release | null {
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		return null;
	}
	if (!data || typeof data !== "object" || Array.isArray(data)) return null;
	const release = data as Record<string, unknown>;
	const tag = typeof release.tag_name === "string" ? release.tag_name.trim() : "";
	const parsed = parseVersion(tag);
	if (!parsed) return null;
	const body = typeof release.body === "string" ? release.body : "";
	const published = typeof release.published_at === "string" ? Date.parse(release.published_at) : Number.NaN;
	return {
		version: tag.replace(/^v/, ""),
		url: typeof release.html_url === "string" && release.html_url.startsWith(RELEASE_PAGE_PREFIX) ? release.html_url : null,
		publishedAt: Number.isFinite(published) ? published : null,
		notes: summarize(body),
		advisory: body.includes(ADVISORY_MARKER),
	};
}

/** The start of the notes as one plain-text line, which is all the panel needs. */
function summarize(body: string): string | null {
	const text = body
		.replace(/<!--[\s\S]*?-->/g, " ")
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/!\[[^\]]*\]\([^)]*\)/g, "")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/^#{1,6}\s+/gm, "")
		.replace(/^\s*[-*+]\s+/gm, "")
		.replace(/[`*_>]/g, "")
		.replace(/\s+/g, " ")
		.trim();
	if (!text) return null;
	return text.length > NOTES_MAX ? `${text.slice(0, NOTES_MAX - 1).trimEnd()}…` : text;
}
