import type {
	Domain,
	EmailEventSetupStatus,
	EmailEventSubscriptionResult,
} from "../../shared/api";
import { cloudflareList, cloudflareRequest } from "../lib/cloudflare-api";
import { getRegistry } from "../registry/RegistryDO";

/** The queue created by scripts/setup-queues.mjs and listed in wrangler.jsonc. */
export const EMAIL_EVENTS_QUEUE = "cfw-mailbox-email-events";

/** Every Email Sending event the ledger understands. */
export const EMAIL_SENDING_EVENTS = [
	"message.delivered",
	"message.deferred",
	"message.bounced",
	"message.failed",
	"message.rejected",
	"message.complained",
] as const;

interface CloudflareQueue {
	queue_id: string;
	queue_name: string;
}

interface CloudflareZone {
	id: string;
	name: string;
}

interface CloudflareSubscription {
	id: string;
	name?: string;
	enabled?: boolean;
	events?: string[];
	source?: { type?: string; zone_id?: string; domain?: string };
	destination?: { type?: string; queue_id?: string };
}

function token(env: Env): string | null {
	return env.EVENTS_SETUP_TOKEN?.trim() || null;
}

function accountId(env: Env): string | null {
	return env.CLOUDFLARE_ACCOUNT_ID?.trim() || null;
}

/** The queue ID for this deployment's queue, or a clear failure. */
export async function resolveQueueId(env: Env): Promise<string> {
	const apiToken = token(env);
	const account = accountId(env);
	if (!apiToken || !account) throw new Error("Set EVENTS_SETUP_TOKEN and CLOUDFLARE_ACCOUNT_ID first");
	const queues = await cloudflareList<CloudflareQueue>(apiToken, `/accounts/${account}/queues?name=${encodeURIComponent(EMAIL_EVENTS_QUEUE)}`);
	const queue = queues.find((entry) => entry.queue_name === EMAIL_EVENTS_QUEUE);
	if (!queue) throw new Error(`Queue ${EMAIL_EVENTS_QUEUE} was not found in this account`);
	return queue.queue_id;
}

/**
 * The zone that owns a sending domain. A sending subdomain uses its parent
 * zone's ID, so try the full name and then each parent in turn.
 */
async function resolveZoneId(env: Env, domain: string, cache: Map<string, string | null>): Promise<string | null> {
	const apiToken = token(env)!;
	const labels = domain.split(".");
	for (let index = 0; index < labels.length - 1; index++) {
		const candidate = labels.slice(index).join(".");
		if (cache.has(candidate)) {
			const cached = cache.get(candidate);
			if (cached) return cached;
			continue;
		}
		const zones = await cloudflareList<CloudflareZone>(apiToken, `/zones?name=${encodeURIComponent(candidate)}`);
		const found = zones.find((zone) => zone.name.toLowerCase() === candidate.toLowerCase())?.id ?? null;
		cache.set(candidate, found);
		if (found) return found;
	}
	return null;
}

async function listSubscriptions(env: Env): Promise<CloudflareSubscription[]> {
	const apiToken = token(env);
	const account = accountId(env);
	if (!apiToken || !account) return [];
	return cloudflareList<CloudflareSubscription>(apiToken, `/accounts/${account}/event_subscriptions/subscriptions`);
}

function body(domain: string, zoneId: string, queueId: string) {
	return {
		name: `cfw-mailbox ${domain}`,
		enabled: true,
		source: { type: "email.sending", zone_id: zoneId, domain },
		destination: { type: "queues.queue", queue_id: queueId },
		events: [...EMAIL_SENDING_EVENTS],
	};
}

/**
 * Whether this deployment's queue is reachable with the operator token. The
 * setup checklist uses it; without the token it reports `configured: false`
 * and makes no request.
 */
export async function emailEventQueueStatus(
	env: Env,
): Promise<{ configured: boolean; found: boolean; error: string | null }> {
	if (!token(env) || !accountId(env)) return { configured: false, found: false, error: null };
	try {
		await resolveQueueId(env);
		return { configured: true, found: true, error: null };
	} catch (err) {
		return { configured: true, found: false, error: err instanceof Error ? err.message : String(err) };
	}
}

/**
 * Removes this deployment's subscription for a domain, so deleting a domain
 * does not leave an orphan in the account. Best effort: the caller decides
 * whether a failure matters.
 */
export async function removeEmailEventSubscription(
	env: Env,
	domain: string,
): Promise<{ removed: boolean; detail: string }> {
	const apiToken = token(env);
	const account = accountId(env);
	if (!apiToken || !account) return { removed: false, detail: "Automatic setup is off." };
	const queueId = await resolveQueueId(env);
	const existing = await listSubscriptions(env);
	const matches = existing.filter(
		(subscription) =>
			subscription.source?.type === "email.sending" &&
			subscription.source.domain?.toLowerCase() === domain.toLowerCase() &&
			subscription.destination?.queue_id === queueId,
	);
	for (const subscription of matches) {
		await cloudflareRequest(apiToken, `/accounts/${account}/event_subscriptions/subscriptions/${subscription.id}`, {
			method: "DELETE",
		});
	}
	return {
		removed: matches.length > 0,
		detail: matches.length ? `Removed ${matches.length} subscription${matches.length === 1 ? "" : "s"}.` : "No subscription to remove.",
	};
}

/** What the admin page shows before an operator clicks Subscribe. */
export async function emailEventSetupStatus(env: Env): Promise<EmailEventSetupStatus> {
	const apiToken = token(env);
	const account = accountId(env);
	const status: EmailEventSetupStatus = {
		configured: !!(apiToken && account),
		tokenConfigured: !!apiToken,
		accountConfigured: !!account,
		queueName: EMAIL_EVENTS_QUEUE,
		queueFound: false,
		subscriptions: [],
		error: null,
	};
	if (!status.configured) return status;
	try {
		const queueId = await resolveQueueId(env);
		status.queueFound = true;
		const subscriptions = await listSubscriptions(env);
		status.subscriptions = subscriptions
			.filter((subscription) => subscription.destination?.queue_id === queueId && subscription.source?.type === "email.sending")
			.map((subscription) => ({
				id: subscription.id,
				domain: subscription.source?.domain ?? "",
				enabled: subscription.enabled !== false,
			}))
			.filter((subscription) => !!subscription.domain);
	} catch (err) {
		status.error = err instanceof Error ? err.message : String(err);
	}
	return status;
}

/**
 * Creates or enables one Email Sending event subscription per domain in the
 * directory. The token needs `Queues Write` and `Zone Read`.
 */
export async function subscribeEmailEvents(env: Env): Promise<EmailEventSubscriptionResult[]> {
	const apiToken = token(env);
	const account = accountId(env);
	if (!apiToken || !account) throw new Error("Set EVENTS_SETUP_TOKEN and CLOUDFLARE_ACCOUNT_ID first");
	const queueId = await resolveQueueId(env);
	const existing = await listSubscriptions(env);
	const domains: Domain[] = await getRegistry(env).listDomains();
	const zones = new Map<string, string | null>();
	const results: EmailEventSubscriptionResult[] = [];
	for (const domain of domains) {
		const name = domain.domain;
		try {
			const zoneId = await resolveZoneId(env, name, zones);
			if (!zoneId) {
				results.push({ domain: name, status: "error", detail: "No Cloudflare zone found. Add Zone Read to the token." });
				continue;
			}
			const current = existing.find(
				(subscription) =>
					subscription.source?.type === "email.sending" &&
					subscription.source.domain?.toLowerCase() === name.toLowerCase() &&
					subscription.destination?.queue_id === queueId,
			);
			if (current) {
				const desired = body(name, zoneId, queueId);
				const unchanged =
					current.enabled !== false &&
					JSON.stringify([...new Set(current.events ?? [])].sort()) === JSON.stringify([...desired.events].sort());
				if (unchanged) {
					results.push({ domain: name, status: "unchanged", detail: "Already subscribed." });
					continue;
				}
				// Re-send the full body so an older subscription gains the new events.
				await cloudflareRequest(apiToken, `/accounts/${account}/event_subscriptions/subscriptions/${current.id}`, {
					method: "PATCH",
					body: desired,
				});
				results.push({ domain: name, status: "updated", detail: "Subscription updated." });
				continue;
			}
			await cloudflareRequest(apiToken, `/accounts/${account}/event_subscriptions/subscriptions`, {
				method: "POST",
				body: body(name, zoneId, queueId),
			});
			results.push({ domain: name, status: "created", detail: "Subscription created." });
		} catch (err) {
			results.push({ domain: name, status: "error", detail: err instanceof Error ? err.message : String(err) });
		}
	}
	return results;
}
