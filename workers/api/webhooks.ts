import { Hono, type Context } from "hono";
import { z } from "zod";
import {
	type WebhookDelivery,
	type WebhookEndpoint,
	type WebhookEventType,
	WEBHOOK_EVENT_TYPES,
} from "../../shared/webhooks";
import { type OutboundUrlCheck, checkOutboundUrl } from "../../shared/outbound-url";
import { canUseMailbox, hasScope, isAdminForMailboxes } from "../auth/principal";
import { canStoreSecrets } from "../lib/crypto";
import { HttpError } from "../lib/http";
import { type AppEnv, audit, parseBody } from "./common";
import { getRegistry } from "../registry/RegistryDO";

type Registry = ReturnType<typeof getRegistry>;

/**
 * Admin webhook endpoints. A browser user must be an admin; a token needs the
 * `webhooks:manage` scope (enforced by the API's scope table, and checked again
 * here so the route is safe on its own). The signing secret is only ever in a
 * create or rotate response.
 */

const Id = z.string().min(1).max(100);
const Name = z.string().trim().min(1, "Give the endpoint a name").max(100);
const Events = z.array(z.enum(WEBHOOK_EVENT_TYPES)).min(1, "Choose at least one event").max(WEBHOOK_EVENT_TYPES.length);
const MailboxIds = z.array(Id).max(1000).default([]);
const Url = z.string().trim().min(1, "Enter a URL").max(2048);

const CreateBody = z.object({
	name: Name,
	url: Url,
	events: Events,
	mailboxIds: MailboxIds,
	enabled: z.boolean().optional(),
});
const UpdateBody = z
	.object({
		name: Name.optional(),
		url: Url.optional(),
		events: Events.optional(),
		mailboxIds: MailboxIds.optional(),
		enabled: z.boolean().optional(),
	})
	.refine(
		(body) =>
			body.name !== undefined ||
			body.url !== undefined ||
			body.events !== undefined ||
			body.mailboxIds !== undefined ||
			body.enabled !== undefined,
		"Nothing to update",
	);
const DeliveriesQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) });

function requireWebhookAccess(c: Context<AppEnv>): void {
	const identity = c.get("identity");
	const allowed = identity.kind === "token" ? hasScope(identity, "webhooks:manage") : identity.isAdmin;
	if (!allowed) throw new HttpError(403, "Admins only");
}

/** A fresh signing secret: 32 random bytes, hex. Shown once. */
export function newWebhookSecret(): string {
	return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The endpoint guard. `APP_ORIGIN` names this deployment when it is set; the
 * request's own host covers the case where it isn't.
 */
function outbound(c: Context<AppEnv>, raw: string): OutboundUrlCheck {
	let selfHosts: string[] = [];
	try {
		selfHosts = [new URL(c.req.url).hostname];
	} catch {
		// A malformed request URL isn't our host; the guard has enough checks anyway.
	}
	return checkOutboundUrl(raw, { appOrigin: c.env.APP_ORIGIN, selfHosts });
}

function requireUrl(c: Context<AppEnv>, raw: string): string {
	const checked = outbound(c, raw);
	if (!checked.ok) throw new HttpError(400, checked.reason);
	return checked.url.toString();
}

/**
 * An endpoint's mailbox list is an authorization boundary, not just a filter:
 * a token limited to some mailboxes must not subscribe to events from the
 * others, and an empty list (all mailboxes) is refused for it.
 */
function withinPrincipal(c: Context<AppEnv>, mailboxIds: string[]): boolean {
	const identity = c.get("identity");
	if (identity.kind !== "token" || identity.mailboxIds.length === 0) return true;
	if (mailboxIds.length === 0) return false;
	return mailboxIds.every((id) => canUseMailbox(identity, id));
}

/**
 * Whether the caller still has a role in every mailbox the endpoint names.
 * An empty list means every mailbox, and delivery checks the role per event.
 */
async function withinRoles(c: Context<AppEnv>, registry: Registry, ids: string[]): Promise<boolean> {
	const identity = c.get("identity");
	const admin = await isAdminForMailboxes(c.env, identity);
	for (const id of ids) {
		if (!(await registry.roleFor(id, identity.email, admin))) return false;
	}
	return true;
}

async function requireMailboxes(c: Context<AppEnv>, registry: Registry, ids: string[]): Promise<string[]> {
	const unique = [...new Set(ids)];
	for (const id of unique) {
		if (!(await registry.getMailbox(id))) throw new HttpError(400, `Mailbox ${id} not found`);
	}
	if (!withinPrincipal(c, unique)) {
		throw new HttpError(403, "This token can't manage a webhook for those mailboxes");
	}
	// 404 like the mailbox routes, so a mailbox the caller cannot open is not confirmed.
	if (!(await withinRoles(c, registry, unique))) throw new HttpError(404, "Mailbox not found");
	return unique;
}

/** Fetches an endpoint only when the caller may see and still reach its whole scope. */
async function scopedEndpoint(c: Context<AppEnv>, id: string): Promise<WebhookEndpoint> {
	const registry = getRegistry(c.env);
	const endpoint = await registry.getWebhookEndpoint(id);
	if (!endpoint || !withinPrincipal(c, endpoint.mailboxIds)) throw new HttpError(404, "Webhook not found");
	if (!(await withinRoles(c, registry, endpoint.mailboxIds))) throw new HttpError(404, "Webhook not found");
	return endpoint;
}

function eventList(events: WebhookEventType[]): WebhookEventType[] {
	return [...new Set(events)];
}

export const webhookRoutes = new Hono<AppEnv>();

webhookRoutes.use("*", async (c, next) => {
	requireWebhookAccess(c);
	await next();
});

webhookRoutes.get("/", async (c) => {
	const registry = getRegistry(c.env);
	const visible: WebhookEndpoint[] = [];
	for (const endpoint of await registry.listWebhookEndpoints()) {
		if (withinPrincipal(c, endpoint.mailboxIds) && (await withinRoles(c, registry, endpoint.mailboxIds))) {
			visible.push(endpoint);
		}
	}
	return c.json<WebhookEndpoint[]>(visible);
});

webhookRoutes.post("/", async (c) => {
	if (!canStoreSecrets(c.env)) {
		throw new HttpError(400, "Set the ENCRYPTION_KEY secret before creating webhooks: it seals their signing secrets.");
	}
	const body = await parseBody(c.req.raw, CreateBody);
	const registry = getRegistry(c.env);
	const mailboxIds = await requireMailboxes(c, registry, body.mailboxIds);
	const secret = newWebhookSecret();
	const endpoint = await registry.createWebhookEndpoint({
		name: body.name,
		url: requireUrl(c, body.url),
		events: eventList(body.events),
		mailboxIds,
		secret,
		createdBy: c.get("identity").email,
	});
	if (body.enabled === false) await registry.updateWebhookEndpoint(endpoint.id, { enabled: false });
	const saved = (await registry.getWebhookEndpoint(endpoint.id)) ?? endpoint;
	await audit(c, "webhook.created", saved.id, { name: saved.name, url: saved.url });
	return c.json({ endpoint: saved, secret }, 201);
});

webhookRoutes.get("/:id", async (c) => {
	const endpoint = await scopedEndpoint(c, c.req.param("id"));
	return c.json<WebhookEndpoint>(endpoint);
});

webhookRoutes.patch("/:id", async (c) => {
	await scopedEndpoint(c, c.req.param("id"));
	const body = await parseBody(c.req.raw, UpdateBody);
	const registry = getRegistry(c.env);
	const patch = {
		...(body.name !== undefined ? { name: body.name } : {}),
		...(body.url !== undefined ? { url: requireUrl(c, body.url) } : {}),
		...(body.events !== undefined ? { events: eventList(body.events) } : {}),
		...(body.mailboxIds !== undefined ? { mailboxIds: await requireMailboxes(c, registry, body.mailboxIds) } : {}),
		...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
	};
	const endpoint = await registry.updateWebhookEndpoint(c.req.param("id"), patch);
	if (!endpoint) throw new HttpError(404, "Webhook not found");
	await audit(c, "webhook.updated", endpoint.id, { name: endpoint.name, url: endpoint.url, enabled: endpoint.enabled });
	return c.json<WebhookEndpoint>(endpoint);
});

webhookRoutes.delete("/:id", async (c) => {
	const id = c.req.param("id");
	await scopedEndpoint(c, id);
	if (!(await getRegistry(c.env).deleteWebhookEndpoint(id))) throw new HttpError(404, "Webhook not found");
	await audit(c, "webhook.removed", id);
	return c.body(null, 204);
});

webhookRoutes.post("/:id/rotate-secret", async (c) => {
	if (!canStoreSecrets(c.env)) throw new HttpError(400, "Set the ENCRYPTION_KEY secret before rotating webhook secrets.");
	await scopedEndpoint(c, c.req.param("id"));
	const secret = newWebhookSecret();
	const id = c.req.param("id");
	if (!(await getRegistry(c.env).rotateWebhookSecret(id, secret))) {
		throw new HttpError(404, "Webhook not found");
	}
	await audit(c, "webhook.secret_rotated", id);
	return c.json({ secret });
});

webhookRoutes.post("/:id/test", async (c) => {
	await scopedEndpoint(c, c.req.param("id"));
	const result = await getRegistry(c.env).testWebhookEndpoint(c.req.param("id"));
	if (!result) throw new HttpError(404, "Webhook not found");
	await audit(c, "webhook.tested", c.req.param("id"), {
		ok: result.result.ok,
		status: result.result.status,
		error: result.result.error,
	});
	return c.json({
		ok: result.result.ok,
		status: result.result.status,
		error: result.result.error,
		deliveryId: result.deliveryId,
	});
});

webhookRoutes.get("/:id/deliveries", async (c) => {
	const query = DeliveriesQuery.safeParse(c.req.query());
	if (!query.success) throw new HttpError(400, query.error.issues.map((i) => i.message).join("; "));
	const registry = getRegistry(c.env);
	await scopedEndpoint(c, c.req.param("id"));
	return c.json<WebhookDelivery[]>(await registry.listWebhookDeliveries(c.req.param("id"), query.data.limit));
});

webhookRoutes.post("/deliveries/:deliveryId/retry", async (c) => {
	const registry = getRegistry(c.env);
	const deliveryId = c.req.param("deliveryId");
	const delivery = await registry.getWebhookDelivery(deliveryId);
	if (!delivery) throw new HttpError(404, "Delivery not found");
	await scopedEndpoint(c, delivery.endpointId);
	const result = await registry.retryWebhookDelivery(deliveryId);
	if (!result) throw new HttpError(404, "Delivery not found");
	await audit(c, "webhook.delivery_retried", deliveryId, { ok: result.ok, status: result.status });
	return c.json<WebhookDelivery>((await registry.getWebhookDelivery(deliveryId))!);
});
