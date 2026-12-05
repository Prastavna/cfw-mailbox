import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { FilterPreview, MailFilter, ThreadPage } from "../shared/api";
import { api } from "../workers/api";
import { handleInbound } from "../workers/email/inbound";
import { getRegistry } from "../workers/registry/RegistryDO";
import { eml, inbound, makeMailbox } from "./helpers";

const BASE = "http://localhost";
const json = (method: string, body: unknown): RequestInit => ({
	method,
	headers: { "content-type": "application/json" },
	body: JSON.stringify(body),
});

/** The API as the dev user (an administrator), or as a member. */
const as = (email: string, path: string, init?: RequestInit) => api.fetch(new Request(`${BASE}${path}`, init), { ...env, DEV_USER_EMAIL: email });
const get = async <T>(path: string, email?: string) => (await as(email ?? env.DEV_USER_EMAIL, path)).json<T>();
const send = (path: string, body: unknown, method = "POST", email?: string) =>
	as(email ?? env.DEV_USER_EMAIL, path, json(method, body));

const MEMBER = "member@example.test";
const OTHER = "other@example.test";
const VIEWER = "viewer@example.test";

async function setup() {
	const mb = await makeMailbox();
	const apiPath = `/api/mailboxes/${mb.id}`;
	const registry = getRegistry(env);
	await registry.setMember(mb.id, MEMBER, "member");
	await registry.setMember(mb.id, OTHER, "member");
	await registry.setMember(mb.id, VIEWER, "viewer");
	const deliver = async (opts: Omit<Parameters<typeof eml>[0], "to">) => {
		const { message } = inbound(eml({ to: mb.address, ...opts }), mb.address);
		await handleInbound(message, env);
	};
	const filter = (actions: Record<string, unknown>, applyToExisting = false) =>
		send(`${apiPath}/filters`, { query: "from:client@sender.test", actions, applyToExisting });
	const inbox = async () => (await get<ThreadPage>(`${apiPath}/threads?label=ALL`)).threads;
	return { mb, apiPath, registry, deliver, filter, inbox };
}

describe("filter routing", () => {
	it("assigns matching mail to a member, and leaves an owned conversation alone", async () => {
		const { apiPath, deliver, filter, inbox } = await setup();

		expect((await filter({ assignTo: MEMBER })).status).toBe(201);
		await deliver({ from: "Client <client@sender.test>", subject: "New request", messageId: "route-1@x.test" });
		const [first] = await inbox();
		expect(first!.assignedTo).toBe(MEMBER);
		expect((await get<ThreadPage>(`${apiPath}/threads?label=ASSIGNED`, MEMBER)).threads.map((t) => t.id)).toEqual([first!.id]);

		// Testing a rule counts the conversations it would touch, without changing anything.
		const preview = await send(`${apiPath}/filters/preview`, { query: "from:client@sender.test" });
		expect(preview.status).toBe(200);
		expect(await preview.json<FilterPreview>()).toEqual({ conversations: 1, truncated: false, subjects: ["New request"] });
		expect((await send(`${apiPath}/filters/preview`, { query: "   " })).status).toBe(400);

		// A second rule must not take the conversation away from the person already on it.
		expect((await filter({ assignTo: OTHER })).status).toBe(201);
		await deliver({
			from: "Client <client@sender.test>",
			subject: "Re: New request",
			messageId: "route-2@x.test",
			inReplyTo: "route-1@x.test",
			references: ["route-1@x.test"],
		});
		const [stillFirst] = await inbox();
		expect(stillFirst!.id).toBe(first!.id);
		expect(stillFirst!.assignedTo).toBe(MEMBER);
		expect((await get<ThreadPage>(`${apiPath}/threads?label=ASSIGNED`, OTHER)).threads).toEqual([]);
	});

	it("only routes to people who can work in the mailbox", async () => {
		const { filter } = await setup();
		expect((await filter({ assignTo: VIEWER })).status).toBe(400);
		expect((await filter({ assignTo: "stranger@example.test" })).status).toBe(400);
		// An administrator can route mail to themselves without a membership row.
		expect((await filter({ assignTo: env.DEV_USER_EMAIL })).status).toBe(201);
	});

	it("stops routing to somebody who loses the mailbox", async () => {
		const { mb, apiPath, deliver, filter, inbox } = await setup();
		await filter({ assignTo: MEMBER });

		// Demoting the member to viewer clears both existing work and future routing.
		expect((await send(`/api/admin/mailboxes/${mb.id}/members`, { email: MEMBER, role: "viewer" }, "PUT")).status).toBe(200);
		expect((await get<MailFilter[]>(`${apiPath}/filters`))[0]!.actions.assignTo).toBeNull();
		await deliver({ from: "Client <client@sender.test>", subject: "After demotion", messageId: "route-5@x.test" });
		expect((await inbox())[0]!.assignedTo).toBeNull();

		// Removing a member does the same.
		expect((await filter({ assignTo: OTHER })).status).toBe(201);
		expect((await send(`/api/admin/mailboxes/${mb.id}/members/${OTHER}`, null, "DELETE")).status).toBe(204);
		expect((await get<MailFilter[]>(`${apiPath}/filters`)).some((f) => f.actions.assignTo !== null)).toBe(false);
	});

	it("fills only unowned conversations when applied to existing mail", async () => {
		const { apiPath, deliver, filter, inbox } = await setup();
		await deliver({ from: "Client <client@sender.test>", subject: "Already here", messageId: "route-3@x.test" });
		await deliver({ from: "Client <client@sender.test>", subject: "Another", messageId: "route-4@x.test" });
		const owned = (await inbox()).find((t) => t.subject === "Already here")!;
		expect((await send(`${apiPath}/threads/${owned.id}/assign`, { to: OTHER })).status).toBe(200);

		expect((await filter({ assignTo: MEMBER }, true)).status).toBe(201);
		const bySubject = new Map((await inbox()).map((t) => [t.subject, t.assignedTo]));
		// The backfill gives the unowned conversation away and leaves the other alone.
		expect(bySubject.get("Another")).toBe(MEMBER);
		expect(bySubject.get("Already here")).toBe(OTHER);
	});
});
