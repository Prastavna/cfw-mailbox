/**
 * The version this build reports.
 *
 * `package.json`, this constant and the release's git tag must agree. The
 * version is a checked-in string rather than a bundler define so the Worker,
 * the tests and the static demo all read exactly the same value.
 */
export const APP_VERSION = "0.15.0";

export interface ParsedVersion {
	major: number;
	minor: number;
	patch: number;
	/** Everything after `-`, or null for a final release. */
	prerelease: string | null;
}

/** Parses `v1.2.3` and `1.2.3-beta.2`, ignoring build metadata. Null when it isn't a version. */
export function parseVersion(value: string): ParsedVersion | null {
	const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value.trim());
	if (!match) return null;
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
		prerelease: match[4] ?? null,
	};
}

/**
 * Whether `latest` is a later release than `current`. Anything unparseable is
 * not newer, so a malformed tag never tells someone they're out of date.
 * A prerelease sorts below its final release.
 */
export function isNewer(latest: string, current: string): boolean {
	const a = parseVersion(latest);
	const b = parseVersion(current);
	if (!a || !b) return false;
	if (a.major !== b.major) return a.major > b.major;
	if (a.minor !== b.minor) return a.minor > b.minor;
	if (a.patch !== b.patch) return a.patch > b.patch;
	return a.prerelease === null && b.prerelease !== null;
}
