#!/usr/bin/env node
/**
 * Isolation guard.
 *
 * This project is one deployment, on one domain, in this repository. Per
 * AGENTS.md the domain lives in the Cloudflare account, and this checkout talks
 * to this repository only. Each check below is a way that tie could come back.
 *
 * Run with `pnpm run check:isolation`; CI runs it on every push and pull request.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** Repositories this project may link to: itself, its upstream inspiration, the skills CLI. */
const ALLOWED_REPOS = new Set(["Prastavna/cfw-mailbox", "cloudflare/agentic-inbox", "vercel-labs/skills"]);

/** Hosts that would mean another deployment of this app. AGENTS.md names them as examples, so it is skipped. */
const FOREIGN_HOSTS = ["workers.dev", "pages.dev", "vercel.app", "netlify.app", "ngrok"];

/** This script and AGENTS.md name the rules, so they are not scanned for them. */
const EXCLUDED = [":!AGENTS.md", ":!scripts/check-isolation.mjs"];

const failures = [];
const fail = (message) => failures.push(message);

/** `git grep` exits 1 when nothing matches; that is a pass, not an error. */
function git(...args) {
	try {
		return execFileSync("git", args, { encoding: "utf8" });
	} catch (error) {
		if (error.status === 1) return "";
		throw error;
	}
}

const matches = (pattern) =>
	git("grep", "-lIE", pattern, "--", ".", ...EXCLUDED).split("\n").filter(Boolean);

process.chdir(git("rev-parse", "--show-toplevel").trim());

// 1. One remote, and no refs fetched from somebody else's repository.
const extraRemotes = git("remote")
	.split("\n")
	.filter((name) => name && name !== "origin");
if (extraRemotes.length) fail(`extra git remotes: ${extraRemotes.join(", ")} (this project has one: origin)`);

const foreignRefs = git("for-each-ref", "--format=%(refname)", "refs/remotes")
	.split("\n")
	.filter((ref) => ref && !ref.startsWith("refs/remotes/origin/"))
	// actions/checkout creates this ref for a pull request; it is not a remote.
	.filter((ref) => !/^refs\/remotes\/pull\/\d+\/(merge|head)$/.test(ref));
if (foreignRefs.length) fail(`refs from another repository: ${foreignRefs.join(", ")}`);

// 2. The production domain is set in the Cloudflare account, not pinned here.
const wrangler = readFileSync("wrangler.jsonc", "utf8")
	.replace(/\/\*[\s\S]*?\*\//g, "")
	.replace(/(^|[^:])\/\/.*$/gm, "");
for (const [pattern, message] of [
	[/"routes"\s*:/, "wrangler.jsonc declares routes; keep the domain in the Cloudflare account"],
	[/"workers_dev"\s*:\s*true/, "wrangler.jsonc enables workers_dev"],
	[/"preview_urls"\s*:\s*true/, "wrangler.jsonc enables preview_urls"],
]) {
	if (pattern.test(wrangler)) fail(`${message} (see AGENTS.md)`);
}

// 3. No other host to be served from.
for (const host of FOREIGN_HOSTS) {
	const hits = matches(host.replaceAll(".", "\\."));
	if (hits.length) fail(`${host} appears in ${hits.join(", ")}; this project is served from its own domain only`);
}

// 4. Links only to this repository (plus its upstream inspiration and the skills CLI).
// The leading character keeps `api.github.com/...` from looking like a link to a
// repository called "repos/Prastavna"; only the bare host is a repository link.
const links = git(
	"grep",
	"-IohE",
	"(^|[^A-Za-z0-9_.-])github\\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+",
	"--",
	".",
	...EXCLUDED,
)
	.split("\n")
	.filter(Boolean)
	.map((link) => link.replace(/^[^A-Za-z0-9]+/, "").replace("github.com/", "").replace(/\.git$/, ""));
for (const link of new Set(links)) {
	if (!ALLOWED_REPOS.has(link)) fail(`link to another repository: github.com/${link}`);
}

// 5. Nothing that only resolves on one machine.
const absolute = git("grep", "-nIE", "/(home|Users)/[A-Za-z0-9._-]+/", "--", ".", ...EXCLUDED).trim();
if (absolute) fail(`absolute paths outside this checkout:\n${absolute}`);

if (failures.length) {
	console.error(`Isolation check failed:\n${failures.map((message) => `  - ${message}`).join("\n")}`);
	process.exit(1);
}
console.log("Isolation check passed: one remote, one domain, no other repositories.");
