import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Me, ThreadPage } from "../shared/api";
import { api } from "../workers/api";
import { getRegistry } from "../workers/registry/RegistryDO";
import { makeMailbox } from "./helpers";

const json = (method: string, body: unknown): RequestInit => ({
	method,
	headers: { "content-type": "application/json" },
	body: JSON.stringify(body),
});

/** A request as this user; the API is called directly so the dev identity can vary. */
const as = (email: string, path: string, init?: RequestInit) =>
	api.fetch(new Request(`http://localhost${path}`, init), { ...env, DEV_USER_EMAIL: email });

const get = async <T>(email: string, path: string) => (await as(email, path)).json<T>();

describe("read-only delegates", () => {
	it("can read a mailbox but not change it", async () => {
		const mb = await makeMailbox();
		const viewer = "viewer@example.test";
		const registry = getRegistry(env);
		expect((await registry.setMember(mb.id, viewer, "viewer")).ok).toBe(true);

		// Visible as a viewer, and reading works.
		const me = await get<Me>(viewer, "/api/me");
		expect(me.mailboxes.find((m) => m.id === mb.id)?.role).toBe("viewer");
		const list = await as(viewer, `/api/mailboxes/${mb.id}/threads?label=INBOX`);
		expect(list.status).toBe(200);
		expect((await list.json<ThreadPage>()).threads).toEqual([]);

		// Every state change is refused.
		for (const [path, init] of [
			[`/api/mailboxes/${mb.id}/threads/modify`, json("POST", { threadIds: ["x"], addLabelIds: ["STARRED"] })],
			[`/api/mailboxes/${mb.id}/drafts`, json("POST", { subject: "Hi", html: "<p>x</p>" })],
			[`/api/mailboxes/${mb.id}/labels`, json("POST", { name: "Trips" })],
			[`/api/mailboxes/${mb.id}/settings`, json("PATCH", { signature: "x" })],
			[`/api/mailboxes/${mb.id}/filters`, json("POST", { query: "from:x@y.test", actions: { archive: true } })],
		] as const) {
			expect((await as(viewer, path, init)).status, `${init.method} ${path}`).toBe(403);
		}
	});

	it("still lets members and owners change the mailbox", async () => {
		const mb = await makeMailbox();
		const member = "member@example.test";
		expect((await getRegistry(env).setMember(mb.id, member, "member")).ok).toBe(true);
		const res = await as(member, `/api/mailboxes/${mb.id}/settings`, json("PATCH", { signature: "Member" }));
		expect(res.status).toBe(200);
	});

	it("refuses viewer access to mailboxes they aren't a member of", async () => {
		const mb = await makeMailbox();
		expect((await as("stranger@example.test", `/api/mailboxes/${mb.id}/threads?label=INBOX`)).status).toBe(404);
		// The admin path still sees every mailbox.
		const admin = await exports.default.fetch(new Request(`http://localhost/api/mailboxes/${mb.id}/threads?label=INBOX`));
		expect(admin.status).toBe(200);
	});
});
