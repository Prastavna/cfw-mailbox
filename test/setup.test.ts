import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { SetupStatus } from "../shared/api";
import { handleInbound } from "../workers/email/inbound";
import { eml, inbound, makeMailbox } from "./helpers";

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
});
