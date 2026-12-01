/**
 * Where the server may send a webhook.
 *
 * Endpoints are typed in by an admin, so they are an SSRF surface: without a
 * guard, an endpoint could point at the deployment itself, at a private network
 * address, or at a cloud metadata service. This check is deliberately literal —
 * it resolves nothing (Workers `fetch` does the DNS lookup), so it refuses IP
 * literals outright and blocks the obvious local hostnames. It runs when an
 * endpoint is created or edited and again before every attempt, because DNS can
 * change between the two.
 */

/** Longer than any reasonable endpoint; keeps rows and logs small. */
const MAX_URL_LENGTH = 2048;

/** Names that only ever mean "this machine" or a local network. */
const BLOCKED_HOSTNAMES = new Set([
	"localhost",
	"localhost.localdomain",
	"ip6-localhost",
	"ip6-loopback",
	"metadata",
	"metadata.google.internal",
	"instance-data",
	"kubernetes",
	"kubernetes.default",
	"kubernetes.default.svc",
]);

/** Suffixes that are private by definition (RFC 6761, RFC 8375, and common intranet names). */
const BLOCKED_SUFFIXES = [".localhost", ".local", ".localdomain", ".internal", ".home.arpa", ".intranet", ".lan", ".corp"];

/** Disposable hosting suffixes; the deployment's own host is checked separately below. */
const BLOCKED_HOST_PATTERNS = [/\.(?:workers|pages)\.dev$/];

export interface OutboundUrlOptions {
	/** This deployment's public origin (`APP_ORIGIN`), when it is configured. */
	appOrigin?: string | null;
	/** Any other host name that is ours, such as the origin of the current request. */
	selfHosts?: readonly string[];
}

export type OutboundUrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

const refuse = (reason: string): OutboundUrlCheck => ({ ok: false, reason });

/** IPv4 and IPv6 literals, including the forms the URL parser normalises them into. */
function isIpLiteral(hostname: string): boolean {
	if (hostname.startsWith("[") || hostname.includes(":")) return true;
	return /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);
}

function hostOf(raw: string | null | undefined): string | null {
	if (!raw) return null;
	try {
		return new URL(raw).hostname.toLowerCase().replace(/\.$/, "");
	} catch {
		return null;
	}
}

/**
 * Accepts an absolute `https://` URL on port 443 whose host is a public name.
 * Never throws.
 */
export function checkOutboundUrl(raw: string, options: OutboundUrlOptions = {}): OutboundUrlCheck {
	const trimmed = raw.trim();
	if (!trimmed) return refuse("Enter a URL");
	if (trimmed.length > MAX_URL_LENGTH) return refuse("That URL is too long");

	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		return refuse("Enter a complete https:// URL");
	}

	if (url.protocol !== "https:") return refuse("Webhook URLs must use https://");
	if (url.username || url.password) return refuse("Don't put credentials in the URL");
	if (url.port && url.port !== "443") return refuse("Webhook URLs must use port 443");

	// A trailing dot is the same host to DNS; strip it so it can't sidestep a check.
	const host = url.hostname.toLowerCase().replace(/\.$/, "");
	if (!host) return refuse("That URL has no host name");
	if (isIpLiteral(host)) return refuse("Use a host name, not an IP address");
	if (!host.includes(".") || BLOCKED_HOSTNAMES.has(host)) return refuse("That host name isn't allowed");
	if (BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return refuse("That host name isn't allowed");
	if (BLOCKED_HOST_PATTERNS.some((pattern) => pattern.test(host))) return refuse("That host name isn't allowed");

	const ours = new Set<string>();
	const appHost = hostOf(options.appOrigin);
	if (appHost) ours.add(appHost);
	for (const candidate of options.selfHosts ?? []) {
		const name = hostOf(candidate) ?? candidate.trim().toLowerCase().replace(/\.$/, "").split(":")[0];
		if (name) ours.add(name);
	}
	if (ours.has(host)) return refuse("That URL points at this deployment");

	return { ok: true, url };
}
