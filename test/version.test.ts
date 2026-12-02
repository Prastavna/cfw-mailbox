import { describe, expect, it } from "vitest";
import pkg from "../package.json";
import { APP_VERSION, isNewer, parseVersion } from "../shared/version";

describe("app version", () => {
	it("is written once", () => {
		// The release tag, package.json and the constant the Worker reports must agree.
		expect(APP_VERSION).toBe(pkg.version);
	});

	it("parses tags with or without a leading v", () => {
		expect(parseVersion("v0.5.0")).toEqual({ major: 0, minor: 5, patch: 0, prerelease: null });
		expect(parseVersion("0.5.0")).toEqual(parseVersion("v0.5.0"));
		expect(parseVersion("1.2.3-beta.2")?.prerelease).toBe("beta.2");
		expect(parseVersion("not-a-version")).toBeNull();
	});

	it("compares releases", () => {
		expect(isNewer("0.5.0", "0.4.2")).toBe(true);
		expect(isNewer("v0.5.0", "0.5.0")).toBe(false);
		expect(isNewer("0.4.0", "0.5.0")).toBe(false);
		expect(isNewer("1.0.0", "0.9.9")).toBe(true);
	});

	it("never treats junk as an update", () => {
		expect(isNewer("latest", "0.1.0")).toBe(false);
		expect(isNewer("0.5.0", "nightly")).toBe(false);
	});

	it("sorts a prerelease below its final release", () => {
		expect(isNewer("0.5.0", "0.5.0-beta.1")).toBe(true);
		expect(isNewer("0.5.0-beta.1", "0.5.0")).toBe(false);
	});
});
