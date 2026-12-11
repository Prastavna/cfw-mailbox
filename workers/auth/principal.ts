import type { Scope } from "../../shared/api";
import { ALL_SCOPES } from "../../shared/api";
import { normalizeAddress } from "../../shared/address";
import { tokensMatch } from "../lib/crypto";
import { HttpError } from "../lib/http";
import { getRegistry } from "../registry/RegistryDO";
import { adminEmails, authenticate } from "./access";

/**
 * Who is making this request, and what they may do.
 *
 * A person arrives through Cloudflare Access (or the dev shortcut). A token
 * arrives as `Authorization: Bearer ttk_<id>_<secret>` and acts as the person
 * it belongs to, within its scopes and mailboxes. The legacy `MCP_TOKEN`
 * keeps working as an all-scope token labelled "Legacy MCP token".
 */

export type { Scope };

/** How long a token's `last_used_at` is allowed to lag behind its traffic. */
const LAST_USED_INTERVAL_MS = 60_000;

export type Principal =
	| { kind: "user"; email: string; isAdmin: boolean }
	| {
			kind: "token";
			tokenId: string;
			email: string;
			isAdmin: boolean;
			scopes: Scope[];
			/** Empty: every mailbox the email can access. */
			mailboxIds: string[];
			label: string;
			/** The shared MCP_TOKEN secret, kept for existing command-line clients. */
			legacy?: boolean;
	  };

export const TOKEN_PREFIX = "ttk_";
export const LEGACY_TOKEN_ID = "legacy-mcp";

/** A fresh secret in the middle of a token: 32 random bytes, base64url. */
export function newTokenSecret(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	return btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

/** What the registry stores instead of the secret. */
export async function hashTokenSecret(secret: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Splits `ttk_<id>_<secret>`; null when it isn't a token or has no secret. */
function splitToken(provided: string): { id: string; secret: string } | null {
	if (!provided.startsWith(TOKEN_PREFIX)) return null;
	const rest = provided.slice(TOKEN_PREFIX.length);
	const separator = rest.indexOf("_");
	if (separator <= 0 || separator === rest.length - 1) return null;
	return { id: rest.slice(0, separator), secret: rest.slice(separator + 1) };
}

export async function authenticateRequest(request: Request, env: Env): Promise<Principal> {
	const header = request.headers.get("authorization") ?? "";
	if (!header.toLowerCase().startsWith("bearer ")) {
		const identity = await authenticate(request, env);
		return { kind: "user", ...identity };
	}

	const provided = header.slice(7).trim();
	if (!provided) throw new HttpError(401, "Missing bearer token");

	// The original shared secret: an all-scope token for one person.
	if (env.MCP_TOKEN && (await tokensMatch(provided, env.MCP_TOKEN))) {
		const email = normalizeAddress(env.MCP_USER_EMAIL || [...adminEmails(env)][0] || "");
		if (!email) throw new HttpError(500, "Set MCP_USER_EMAIL (or ADMIN_EMAILS) to say who the MCP token acts as");
		return {
			kind: "token",
			tokenId: LEGACY_TOKEN_ID,
			email,
			isAdmin: true,
			scopes: [...ALL_SCOPES],
			mailboxIds: [],
			label: "Legacy MCP token",
			legacy: true,
		};
	}

	const parts = splitToken(provided);
	if (!parts) throw new HttpError(401, "Invalid API token");

	const row = await getRegistry(env).getApiToken(parts.id);
	// Hash both sides and compare in constant time, like any other secret.
	if (!row || !(await tokensMatch(await hashTokenSecret(parts.secret), row.secretHash))) {
		throw new HttpError(401, "Invalid API token");
	}
	if (row.revokedAt !== null) throw new HttpError(401, "This API token has been revoked");
	if (row.expiresAt !== null && row.expiresAt <= Date.now()) throw new HttpError(401, "This API token has expired");

	// Traffic can be frequent; the directory doesn't need an update per request.
	if (row.lastUsedAt === null || Date.now() - row.lastUsedAt > LAST_USED_INTERVAL_MS) {
		const ip = request.headers.get("cf-connecting-ip") ?? null;
		await getRegistry(env).touchApiToken(row.id, ip);
	}

	return {
		kind: "token",
		tokenId: row.id,
		email: row.email,
		isAdmin: row.scopes.includes("admin"),
		scopes: row.scopes,
		mailboxIds: row.mailboxIds,
		label: row.name,
	};
}

/** A person may do everything their role allows; a token needs the scope. */
export function hasScope(principal: Principal, scope: Scope): boolean {
	return principal.kind === "user" || principal.scopes.includes(scope);
}

/**
 * Whether the person behind this principal is an administrator. A token's
 * scopes decide what it may do, not who it belongs to: a read-only token for
 * an admin still reads the mailboxes that admin can open.
 */
export function isAdminPerson(principal: Principal, admins: Set<string>): boolean {
	return principal.isAdmin || admins.has(principal.email);
}

/**
 * Whether this request may administer the deployment. A person is an admin
 * through ADMIN_EMAILS or the registry; a token needs the `admin` scope, even
 * when the person it acts for is an admin.
 */
export async function isAdminRequest(env: Env, principal: Principal): Promise<boolean> {
	if (principal.kind === "token") return principal.isAdmin;
	return isAdminEmail(env, principal.email);
}

/**
 * Whether this request sees every mailbox as an owner. A token still only
 * reaches the mailbox IDs it was limited to; this only decides whether the
 * person behind it is an administrator.
 */
export async function isAdminForMailboxes(env: Env, principal: Principal): Promise<boolean> {
	if (principal.isAdmin) return true;
	return isAdminEmail(env, principal.email);
}

/** Whether an address is an administrator, including registry admins. */
export async function isAdminEmail(env: Env, email: string): Promise<boolean> {
	return adminEmails(env).has(normalizeAddress(email)) || getRegistry(env).isAdmin(email);
}

/** A token restricted to some mailboxes can't use the others. */
export function canUseMailbox(principal: Principal, mailboxId: string): boolean {
	return principal.kind === "user" || principal.mailboxIds.length === 0 || principal.mailboxIds.includes(mailboxId);
}

/** A token, acting on someone's behalf rather than a browser session. */
export function isAgent(principal: Principal): principal is Extract<Principal, { kind: "token" }> {
	return principal.kind === "token";
}
