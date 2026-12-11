#!/usr/bin/env node
/**
 * Build artifact guard.
 *
 * The production build can copy local configuration into `build/` (the Vite
 * plugin writes `.dev.vars` next to the Worker bundle). A deploy must never
 * upload a secret, so this removes known secret-bearing files and fails if one
 * remains. It prints relative paths only, never file contents.
 *
 * Run with `pnpm run check:build`; CI runs it after `pnpm run build`.
 */
import { readdirSync, rmSync } from "node:fs";
import { basename, join, relative } from "node:path";

const BUILD_DIR = "build";

/** Files that carry local secrets, compared against the file name. */
const SECRET_FILES = [
	/^\.dev\.vars(?:\..+)?$/i,
	/^\.env(?:\..+)?$/i,
	/^(?:secrets?|credentials?)\.(?:json|ya?ml|toml|txt|env)$/i,
	/\.(?:pem|key|p12|pfx|jks)$/i,
	/^id_(?:rsa|dsa|ecdsa|ed25519)(?:\..+)?$/i,
];

const isSecret = (name) => SECRET_FILES.some((pattern) => pattern.test(name));

/** Every regular file and symlink below `dir`, recursively. */
function files(dir) {
	const found = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) found.push(...files(path));
		else if (entry.isFile() || entry.isSymbolicLink()) found.push(path);
	}
	return found;
}

let all;
try {
	all = files(BUILD_DIR);
} catch (error) {
	if (error.code === "ENOENT") {
		console.log("Build guard passed: no build directory to check.");
		process.exit(0);
	}
	console.error(`Build guard failed: cannot read ${BUILD_DIR} (${error.message}).`);
	process.exit(1);
}

const removed = [];
for (const path of all) {
	if (!isSecret(basename(path))) continue;
	try {
		rmSync(path, { force: true });
		removed.push(relative(".", path));
	} catch {
		// The rescan below reports it and fails the check. Never print contents.
	}
}

const remaining = files(BUILD_DIR)
	.filter((path) => isSecret(basename(path)))
	.map((path) => relative(".", path));

if (remaining.length) {
	console.error(`Build guard failed: secret-bearing files remain:\n${remaining.map((path) => `  - ${path}`).join("\n")}`);
	process.exit(1);
}

if (removed.length) console.log(`Build guard removed ${removed.length} secret-bearing file(s): ${removed.join(", ")}.`);
console.log("Build guard passed: no secret-bearing files in build/.");
