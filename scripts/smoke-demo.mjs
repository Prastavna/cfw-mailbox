#!/usr/bin/env node
/**
 * Demo smoke test.
 *
 * Builds the static demo (`pnpm run build:demo`) and checks the result:
 * the two HTML entry points exist, and no bundle asks a real host for `/api/`.
 * The demo answers every API call in the browser (app/demo/install.ts), so an
 * absolute API URL would mean it could talk to a server.
 *
 *   node scripts/smoke-demo.mjs
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = join(root, "build", "client");
const failures = [];

const build = spawnSync("pnpm", ["run", "build:demo"], { cwd: root, stdio: "inherit", env: process.env });
if (build.error) failures.push(`could not run pnpm: ${build.error.message}`);
else if (build.status !== 0) failures.push(`build:demo exited with status ${build.status}`);

const index = join(out, "index.html");
const notFound = join(out, "404.html");
for (const [label, path] of [
	["index.html", index],
	["404.html", notFound],
]) {
	if (!existsSync(path)) failures.push(`${label} is missing from build/client`);
	else if (statSync(path).size === 0) failures.push(`${label} is empty`);
}
if (existsSync(index) && existsSync(notFound) && readFileSync(index, "utf8") !== readFileSync(notFound, "utf8")) {
	failures.push("404.html is not a copy of index.html");
}

/** Every built file, so a host can hide in JS, CSS or HTML. */
function builtFiles(dir) {
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		return entry.isDirectory() ? builtFiles(path) : [path];
	});
}

const files = builtFiles(out);
if (files.length === 0) failures.push("build/client is empty");

// An absolute API base for this app's own routes points at a server. Relative `/api/…`
// calls are the demo's fake backend. Provider URLs such as `https://openrouter.ai/api/v1`
// are not the app API and are allowed.
const appApi = /\/(?:mailboxes|me|admin|tokens|unified|health|events|mcp|ai)(?:[/?"'`]|$)/;
const absoluteApi = /(?:https?:)?\/\/[^\s"'`<>()]+?\/api(\/[^\s"'`<>()]*)?/gi;
let demoMarker = false;
for (const file of files) {
	if (!/\.(?:html|js|mjs|css|json)$/.test(file)) continue;
	const text = readFileSync(file, "utf8");
	if (text.includes("Demo with fake data")) demoMarker = true;
	for (const match of text.matchAll(absoluteApi)) {
		const path = match[1] ?? "";
		if (path !== "" && appApi.test(path)) {
			failures.push(`${file.slice(root.length + 1)} fetches an absolute API URL: ${match[0]}`);
		}
	}
}
if (files.some((file) => file.endsWith(".js")) && !demoMarker) {
	failures.push("the bundle has no demo banner text; was it built with DEMO=1?");
}

if (failures.length) {
	console.error(`Demo smoke test failed:\n${failures.map((message) => `  - ${message}`).join("\n")}`);
	process.exit(1);
}
console.log(`Demo smoke test passed: ${files.length} files, no absolute /api/ URL.`);
