import type { Context } from "hono";
import type { z } from "zod";
import type { AuditAction, MailboxRole } from "../../shared/api";
import type { Principal } from "../auth/principal";
import { getRegistry } from "../registry/RegistryDO";
import { HttpError } from "../lib/http";

export type AppEnv = {
	Bindings: Env;
	Variables: { identity: Principal; role: MailboxRole; requestId?: string };
};

export type AppContext = Context<AppEnv>;

/** Largest JSON body accepted: a draft at its size limit, with room for the other fields. */
const MAX_JSON_BYTES = 1024 * 1024;

export async function parseBody<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
	// Requiring JSON forces a CORS preflight for cross-site requests, which blocks form-based CSRF.
	if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
		throw new HttpError(415, "Content-Type must be application/json");
	}
	if (Number(req.headers.get("content-length") ?? 0) > MAX_JSON_BYTES) throw new HttpError(413, "Request body is too large");
	// The header can be missing (chunked uploads), so check what actually arrived too.
	const text = await req.text();
	if (text.length > MAX_JSON_BYTES) throw new HttpError(413, "Request body is too large");
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		throw new HttpError(400, "Body must be JSON");
	}
	const parsed = schema.safeParse(json);
	if (!parsed.success) throw new HttpError(400, parsed.error.issues.map((i) => i.message).join("; "));
	return parsed.data;
}

/**
 * Like parseBody, but accepts an empty request body (for POSTs whose body is optional).
 * Returns null when there is no body.
 */
export async function parseOptionalBody<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T> | null> {
	const text = await req.clone().text();
	if (!text.trim()) return null;
	return parseBody(req, schema);
}

/**
 * Per-user budgets from the Workers rate limiting binding. They're counted per Cloudflare
 * location and are approximate: a guard against runaway clients and scripts, not a quota.
 */
export async function rateLimit(limiter: RateLimit | undefined, key: string) {
	if (!limiter) return;
	const { success } = await limiter.limit({ key });
	if (!success) throw new HttpError(429, "Too many requests. Wait a minute and try again.");
}

/** Who performed an audited action: a person, a token, or a machine entrypoint. */
export interface AuditActor {
	email: string;
	kind: "user" | "token" | "machine";
	tokenId?: string | null;
}

/**
 * Records an administrative change from any entrypoint that holds an actor.
 *
 * It does not need a Hono context, so MCP tools and the import route write the
 * same rows as the browser API. A failed write is logged and never fails the
 * action itself: the audit trail is useful, not a gate.
 */
export async function auditAction(
	env: Env,
	actor: AuditActor,
	action: AuditAction,
	target: string,
	detail?: Record<string, unknown> | null,
): Promise<void> {
	try {
		await getRegistry(env).recordAudit({
			action,
			actor: actor.email,
			actorKind: actor.kind,
			actorToken: actor.kind === "token" ? (actor.tokenId ?? null) : null,
			target,
			detail,
		});
	} catch (err) {
		console.warn("Audit write failed", action, target, String(err));
	}
}

/** Records an administrative change made by the current browser request. */
export async function audit(
	c: Context<AppEnv>,
	action: AuditAction,
	target: string,
	detail?: Record<string, unknown> | null,
): Promise<void> {
	await auditAction(c.env, c.get("identity"), action, target, detail);
}

/**
 * The fixed route class an administrative refusal is filed under. The raw path
 * is left out of the target so a caller cannot write arbitrary text into the
 * shared audit history.
 */
export function auditRouteClass(path: string): string {
	const match = /^\/api\/(admin|tokens|webhooks)(?:\/|$)/.exec(path);
	return match ? `/api/${match[1]}` : "/api";
}

