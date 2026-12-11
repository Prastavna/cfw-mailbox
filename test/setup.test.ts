import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import type { SetupStatus } from "../shared/api";
import { getSetupStatus } from "../workers/api/setup";
import { handleInbound } from "../workers/email/inbound";
import { cloudflareApiTransport } from "../workers/lib/cloudflare-api";
import { eml, inbound, makeMailbox } from "./helpers";

const realFetch = cloudflareApiTransport.fetch;
afterEach(() => {
	cloudflareApiTransport.fetch = realFetch;
});
const answer = (result: unknown) =>
	new Response(JSON.stringify({ success: true, result }), {
		status: 200,
		headers: { "content-type": "application/json" },
	});

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const get = async <T>(path: string) => (await call(path)).json<T>();

describe("first-run setup checklist", () => {
	it("reports configuration and real mail activity without secrets", async () => {
		const mb = await makeMailbox();
		const before = await get<SetupStatus>("/api/admin/setup");
		expect(before.checks.map((check) => check.id)).toEqual([
			"access",
			"administrator",
			"encryption",
			"r2",
			"queue",
			"domains",
			"mailboxes",
			"receiving",
			"sending",
			"delivery-events",
			"tracking",
		]);
		expect(before.checks.find((check) => check.id === "access")).toMatchObject({ state: "info" });
		expect(before.checks.find((check) => check.id === "encryption")).toMatchObject({ state: "done" });
		expect(before.checks.find((check) => check.id === "domains")).toMatchObject({ state: "done" });
		expect(before.checks.find((check) => check.id === "mailboxes")).toMatchObject({ state: "done" });
		expect(before.checks.find((check) => check.id === "receiving")).toMatchObject({ state: "todo" });
		expect(JSON.stringify(before)).not.toContain("test-encryption-key");

		const { message } = inbound(eml({ to: mb.address, subject: "Setup test", text: "hello" }), mb.address);
		await handleInbound(message, env);
		const after = await get<SetupStatus>("/api/admin/setup");
		expect(after.checks.find((check) => check.id === "receiving")).toMatchObject({ state: "done" });
		expect(after.done).toBeGreaterThanOrEqual(before.done);
	});

	it("reports Access as to do until both values are set", async () => {
		const production = { ...env, AUTH_MODE: "access" } as Env;
		const missing = await getSetupStatus({ ...production, ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "" } as Env);
		expect(missing.checks.find((check) => check.id === "access")).toMatchObject({ state: "todo" });
		const ready = await getSetupStatus({
			...production,
			ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
			ACCESS_AUD: "aud",
		} as Env);
		expect(ready.checks.find((check) => check.id === "access")).toMatchObject({ state: "done" });
	});

	it("warns when the R2 bucket does not answer", async () => {
		const broken = {
			...env,
			BUCKET: {
				list: async () => {
					throw new Error("R2 is down");
				},
			},
		} as unknown as Env;
		const status = await getSetupStatus(broken);
		expect(status.checks.find((check) => check.id === "r2")).toMatchObject({
			state: "warn",
			detail: expect.stringContaining("R2 is down"),
		});
	});

	it("confirms the delivery-events queue only when the token is set", async () => {
		const base = await getSetupStatus(env);
		expect(base.checks.find((check) => check.id === "queue")).toMatchObject({ state: "info" });

		const configured = {
			...env,
			EVENTS_SETUP_TOKEN: "test-events-token",
			CLOUDFLARE_ACCOUNT_ID: "test-account-id",
		} as Env;
		cloudflareApiTransport.fetch = async () =>
			answer([{ queue_id: "queue-1", queue_name: "cfw-mailbox-email-events" }]);
		const found = await getSetupStatus(configured);
		expect(found.checks.find((check) => check.id === "queue")).toMatchObject({ state: "done" });

		cloudflareApiTransport.fetch = async () => answer([]);
		const absent = await getSetupStatus(configured);
		expect(absent.checks.find((check) => check.id === "queue")).toMatchObject({
			state: "warn",
			detail: expect.stringContaining("setup:queues"),
		});
	});
});
