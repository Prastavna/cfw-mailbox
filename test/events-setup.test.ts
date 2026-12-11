import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import type { Domain, EmailEventSetupStatus } from "../shared/api";
import { api } from "../workers/api";
import { cloudflareApiTransport } from "../workers/lib/cloudflare-api";
import { subscribeEmailEvents } from "../workers/api/events-setup";

const BASE = "http://localhost";
/** The setup routes need these two secrets; keep them out of the global test env. */
const setupEnv = { ...env, EVENTS_SETUP_TOKEN: "test-events-token", CLOUDFLARE_ACCOUNT_ID: "test-account-id" } as Env;
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
const call = (path: string, init?: RequestInit) => api.fetch(new Request(`${BASE}${path}`, init), setupEnv, ctx);
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();

const realFetch = cloudflareApiTransport.fetch;
afterEach(() => {
	cloudflareApiTransport.fetch = realFetch;
});

interface Captured {
	method: string;
	path: string;
	body: unknown;
}

function mockCloudflare(options: { existing?: unknown[] } = {}) {
	const calls: Captured[] = [];
	cloudflareApiTransport.fetch = async (input, init) => {
		const url = new URL(input.toString());
		const method = init?.method ?? "GET";
		calls.push({ method, path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : null });
		const json = (result: unknown) =>
			new Response(JSON.stringify({ success: true, result }), { status: 200, headers: { "content-type": "application/json" } });
		if (url.pathname.endsWith("/queues")) return json([{ queue_id: "queue-1", queue_name: "cfw-mailbox-email-events" }]);
		if (url.pathname === "/client/v4/zones") return json([{ id: "zone-1", name: url.searchParams.get("name") }]);
		if (url.pathname.endsWith("/event_subscriptions/subscriptions") && method === "GET") return json(options.existing ?? []);
		if (url.pathname.endsWith("/event_subscriptions/subscriptions") && method === "POST") return json({ id: "sub-1" });
		if (/\/event_subscriptions\/subscriptions\/[^/]+$/.test(url.pathname) && method === "PATCH") return json({ id: "sub-1" });
		return json([]);
	};
	return calls;
}

describe("Email sending event setup", () => {
	it("reports the queue and creates one subscription per sending domain", async () => {
		const calls = mockCloudflare();
		const created = await send("/api/admin/domains", { domain: `events-${crypto.randomUUID().slice(0, 6)}.test` });
		const domain = (await created.json<Domain>()).domain;

		const status = await get<EmailEventSetupStatus>("/api/admin/events");
		expect(status).toMatchObject({ configured: true, queueFound: true, queueName: "cfw-mailbox-email-events" });

		const response = await send("/api/admin/events/subscribe", {});
		expect(response.status).toBe(200);
		const body = await response.json<{ results: { domain: string; status: string }[] }>();
		expect(body.results.find((result) => result.domain === domain)).toEqual({
			domain,
			status: "created",
			detail: "Subscription created.",
		});
		const post = calls.find((entry) => entry.method === "POST" && entry.path.endsWith("/event_subscriptions/subscriptions"));
		expect(post?.body).toMatchObject({
			source: { type: "email.sending", zone_id: "zone-1", domain },
			destination: { type: "queues.queue", queue_id: "queue-1" },
			events: expect.arrayContaining(["message.delivered", "message.bounced", "message.complained"]),
		});
	});

	it("updates an existing subscription instead of creating a second one", async () => {
		const domain = `events-${crypto.randomUUID().slice(0, 6)}.test`;
		await send("/api/admin/domains", { domain });
		const calls = mockCloudflare({
			existing: [
				{
					id: "sub-1",
					enabled: false,
					events: ["message.delivered"],
					source: { type: "email.sending", zone_id: "zone-1", domain },
					destination: { type: "queues.queue", queue_id: "queue-1" },
				},
			],
		});
		const response = await send("/api/admin/events/subscribe", {});
		const body = await response.json<{ results: { domain: string; status: string }[] }>();
		expect(body.results).toContainEqual({ domain, status: "updated", detail: "Subscription updated." });
		expect(calls.some((entry) => entry.method === "PATCH" && entry.path.endsWith("/sub-1"))).toBe(true);
		expect(calls.some((entry) => entry.method === "POST" && (entry.body as { source?: { domain?: string } } | null)?.source?.domain === domain)).toBe(false);
	});

	it("refuses to run without the operator token", async () => {
		await expect(subscribeEmailEvents({ ...env, EVENTS_SETUP_TOKEN: "" })).rejects.toThrow(/EVENTS_SETUP_TOKEN/);
	});

	it("uses the parent zone for a sending subdomain and reports a domain with no zone", async () => {
		const suffix = crypto.randomUUID().slice(0, 6);
		const parent = `events-${suffix}.test`;
		const subdomain = `mail.${parent}`;
		const orphan = `orphan-${suffix}.test`;
		await send("/api/admin/domains", { domain: subdomain });
		await send("/api/admin/domains", { domain: orphan });

		const sources: { type: string; zone_id: string; domain: string }[] = [];
		cloudflareApiTransport.fetch = async (input, init) => {
			const url = new URL(input.toString());
			const method = init?.method ?? "GET";
			const json = (result: unknown) =>
				new Response(JSON.stringify({ success: true, result }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			if (url.pathname.endsWith("/queues")) return json([{ queue_id: "queue-1", queue_name: "cfw-mailbox-email-events" }]);
			if (url.pathname === "/client/v4/zones") {
				const name = url.searchParams.get("name");
				return json(name === parent ? [{ id: "zone-parent", name: parent }] : []);
			}
			if (url.pathname.endsWith("/event_subscriptions/subscriptions") && method === "GET") return json([]);
			if (url.pathname.endsWith("/event_subscriptions/subscriptions") && method === "POST") {
				const body = JSON.parse(String(init?.body)) as { source: { type: string; zone_id: string; domain: string } };
				sources.push(body.source);
				return json({ id: "sub-1" });
			}
			return json([]);
		};

		const response = await send("/api/admin/events/subscribe", {});
		const { results } = await response.json<{ results: { domain: string; status: string; detail: string }[] }>();
		expect(results.find((result) => result.domain === subdomain)).toMatchObject({ status: "created" });
		expect(sources).toEqual([{ type: "email.sending", zone_id: "zone-parent", domain: subdomain }]);
		expect(results.find((result) => result.domain === orphan)).toMatchObject({
			status: "error",
			detail: expect.stringMatching(/No Cloudflare zone found/),
		});
	});

	it("removes the domain's subscription when the domain is deleted", async () => {
		const domain = `drop-${crypto.randomUUID().slice(0, 6)}.test`;
		await send("/api/admin/domains", { domain });
		const deleted: string[] = [];
		cloudflareApiTransport.fetch = async (input, init) => {
			const url = new URL(input.toString());
			const method = init?.method ?? "GET";
			const json = (result: unknown) =>
				new Response(JSON.stringify({ success: true, result }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			if (url.pathname.endsWith("/queues")) return json([{ queue_id: "queue-1", queue_name: "cfw-mailbox-email-events" }]);
			if (url.pathname === "/client/v4/zones") return json([{ id: "zone-1", name: url.searchParams.get("name") }]);
			if (url.pathname.endsWith("/event_subscriptions/subscriptions") && method === "GET") {
				return json([
					{
						id: "sub-9",
						enabled: true,
						events: ["message.delivered"],
						source: { type: "email.sending", zone_id: "zone-1", domain },
						destination: { type: "queues.queue", queue_id: "queue-1" },
					},
				]);
			}
			if (url.pathname.endsWith("/event_subscriptions/subscriptions/sub-9") && method === "DELETE") {
				deleted.push(url.pathname);
				return json({ id: "sub-9" });
			}
			return json([]);
		};

		const response = await call(`/api/admin/domains/${domain}`, { method: "DELETE" });
		expect(response.status).toBe(204);
		expect(deleted).toHaveLength(1);
		const audit = await get<{ action: string; target: string }[]>("/api/admin/audit");
		expect(audit).toContainEqual(expect.objectContaining({ action: "events.unsubscribed", target: domain }));
	});

	it("does not let a non-administrator subscribe domains", async () => {
		const response = await api.fetch(
			new Request(`${BASE}/api/admin/events/subscribe`, { method: "POST" }),
			{ ...env, DEV_USER_EMAIL: "stranger@example.test" } as Env,
			ctx,
		);
		expect(response.status).toBe(403);
	});
});
