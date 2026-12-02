#!/usr/bin/env node
/**
 * Version guard.
 *
 * The release tag, package.json and the constant the Worker reports must agree,
 * because Advanced → Update compares that number with the latest GitHub release.
 * Run with `pnpm run check:version`; CI runs it on every push, and on a `v*` tag
 * it also checks that the tag matches.
 */
import { readFileSync } from "node:fs";

const failures = [];
const fail = (message) => failures.push(message);

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const source = readFileSync(new URL("../shared/version.ts", import.meta.url), "utf8");
const constant = /export const APP_VERSION = "([^"]+)"/.exec(source)?.[1] ?? null;

if (!/^\d+\.\d+\.\d+/.test(pkg.version ?? "")) fail(`package.json has no release version (got ${JSON.stringify(pkg.version)})`);
if (constant === null) fail("shared/version.ts does not export APP_VERSION");
else if (constant !== pkg.version) fail(`shared/version.ts says ${constant}, package.json says ${pkg.version}`);

// A tag build must be the version it claims. Branch builds have no tag to compare.
const tag = process.env.GITHUB_REF?.startsWith("refs/tags/") ? process.env.GITHUB_REF.slice("refs/tags/".length) : null;
if (tag !== null) {
	const version = tag.replace(/^v/, "");
	if (!/^v\d+\.\d+\.\d+/.test(tag)) fail(`tag ${tag} is not v<major>.<minor>.<patch>`);
	else if (version !== pkg.version) fail(`tag ${tag} does not match package.json ${pkg.version}`);
}

if (failures.length) {
	console.error(`Version check failed:\n${failures.map((message) => `  - ${message}`).join("\n")}`);
	process.exit(1);
}
console.log(`Version check passed: ${pkg.version}${tag ? ` (tag ${tag})` : ""}.`);
