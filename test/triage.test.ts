import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { AssignThreadResult, Member, ThreadDetail, ThreadNote, ThreadPage } from "../shared/api";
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

/** The API as the dev user (admin by default) or as another member. */
const as = (email: string, path: string, init?: RequestInit) =>
	api.fetch(new Request(`${BASE}${path}`, init), { ...env, DEV_USER_EMAIL: email });
const get = async <T>(path: string, email?: string) => (await as(email ?? env.DEV_USER_EMAIL, path)).json<T>();
const send = (path: string, body: unknown, method = "POST", email?: string) =>
	as(email ?? env.DEV_USER_EMAIL, path, json(method, body));

async function setup() {
	const mb = await makeMailbox();
	const apiPath = `/api/mailboxes/${mb.id}`;
	const { message } = inbound(eml({ to: mb.address, subject: "A question", text: "Can someone take this?" }), mb.address);
	await handleInbound(message, env);
	const thread = (await get<ThreadPage>(`${apiPath}/threads?label=INBOX`)).threads[0]!;
	return { mb, apiPath, thread };
}

const MEMBER = "member@example.test";
const VIEWER = "viewer@example.test";

async function share(mailboxId: string) {
	const registry = getRegistry(env);
	expect((await registry.setMember(mailboxId, MEMBER, "member")).ok).toBe(true);
	expect((await registry.setMember(mailboxId, VIEWER, "viewer")).ok).toBe(true);
}

describe("team triage", () => {
	it("lists the people who can work in the mailbox", async () => {
		const { mb } = await setup();
		await share(mb.id);

		for (const who of [MEMBER, VIEWER]) {
			const members = await get<Member[]>(`/api/mailboxes/${mb.id}/members`, who);
			expect(members.map((m) => [m.userEmail, m.role]).sort()).toEqual([
				[MEMBER, "member"],
				[VIEWER, "viewer"],
			]);
		}
	});

	it("assigns a conversation and finds it in the assigned views and search", async () => {
		const { mb, apiPath, thread } = await setup();
		await share(mb.id);

		const assigned = await send(`${apiPath}/threads/${thread.id}/assign`, { to: MEMBER.toUpperCase() }, "POST", MEMBER);
		expect(assigned.status, await assigned.clone().text()).toBe(200);
		expect(await assigned.json<AssignThreadResult>()).toEqual({ threadId: thread.id, assignedTo: MEMBER });

		// The conversation carries the assignee everywhere it is read.
		expect((await get<ThreadDetail>(`${apiPath}/threads/${thread.id}`)).thread.assignedTo).toBe(MEMBER);
		const mine = await get<ThreadPage>(`${apiPath}/threads?label=ASSIGNED`, MEMBER);
		expect(mine.threads.map((t) => t.id)).toEqual([thread.id]);
		expect((await get<ThreadPage>(`${apiPath}/threads?label=ASSIGNED`, VIEWER)).threads).toEqual([]);

		// Search operators work on the conversation, not on one message.
		const search = async (q: string, who = MEMBER) => (await get<ThreadPage>(`${apiPath}/threads?q=${encodeURIComponent(q)}`, who)).threads.map((t) => t.id);
		expect(await search("assigned:me")).toEqual([thread.id]);
		expect(await search("assigned:any", VIEWER)).toEqual([thread.id]);
		expect(await search(`assigned:${MEMBER}`, VIEWER)).toEqual([thread.id]);
		expect(await search("assigned:none", VIEWER)).toEqual([]);
		expect(await search("assigned:me", VIEWER)).toEqual([]);

		// Clearing it takes the conversation out of the assigned view again.
		const cleared = await send(`${apiPath}/threads/${thread.id}/assign`, { to: null }, "POST", MEMBER);
		expect(cleared.status).toBe(200);
		expect(await cleared.json<AssignThreadResult>()).toEqual({ threadId: thread.id, assignedTo: null });
		expect((await get<ThreadPage>(`${apiPath}/threads?label=ASSIGNED`, MEMBER)).threads).toEqual([]);
		expect(await search("assigned:none", MEMBER)).toEqual([thread.id]);

		const audit = await get<{ action: string; target: string; detail: { to?: string | null } | null }[]>(
			"/api/admin/audit?action=thread.assigned&limit=20",
		);
		expect(audit.some((entry) => entry.target === thread.id && entry.detail?.to === MEMBER)).toBe(true);
	});

	it("only assigns people who can work in the mailbox", async () => {
		const { mb, apiPath, thread } = await setup();
		await share(mb.id);

		expect((await send(`${apiPath}/threads/${thread.id}/assign`, { to: "stranger@example.test" })).status).toBe(400);
		expect((await send(`${apiPath}/threads/${thread.id}/assign`, { to: VIEWER })).status).toBe(400);
		// A viewer cannot change anything, including the assignee.
		expect((await send(`${apiPath}/threads/${thread.id}/assign`, { to: VIEWER }, "POST", VIEWER)).status).toBe(403);
		// An administrator can take a conversation without a membership row.
		expect((await send(`${apiPath}/threads/${thread.id}/assign`, { to: env.DEV_USER_EMAIL })).status).toBe(200);
	});

	it("keeps internal notes for everyone who can open the mailbox", async () => {
		const { mb, apiPath, thread } = await setup();
		await share(mb.id);

		const created = await send(`${apiPath}/threads/${thread.id}/notes`, { body: "  Checking the logs now.  " }, "POST", MEMBER);
		expect(created.status, await created.clone().text()).toBe(201);
		const note = await created.json<ThreadNote>();
		expect(note).toMatchObject({ threadId: thread.id, author: MEMBER, body: "Checking the logs now." });

		const seen = await get<ThreadDetail>(`${apiPath}/threads/${thread.id}`, MEMBER);
		expect(seen.notes.map((n) => [n.author, n.body])).toEqual([[MEMBER, "Checking the logs now."]]);
		// A read-only viewer sees who owns the conversation but not the internal notes.
		const asViewer = await get<ThreadDetail>(`${apiPath}/threads/${thread.id}`, VIEWER);
		expect(asViewer.notes).toEqual([]);
		expect(asViewer.thread.assignedTo).toBeNull();

		// Empty and overlong notes are refused.
		expect((await send(`${apiPath}/threads/${thread.id}/notes`, { body: "   " }, "POST", MEMBER)).status).toBe(400);
		expect((await send(`${apiPath}/threads/${thread.id}/notes`, { body: "x".repeat(4001) }, "POST", MEMBER)).status).toBe(400);
		// A viewer can read notes but not write them.
		expect((await send(`${apiPath}/threads/${thread.id}/notes`, { body: "Hello" }, "POST", VIEWER)).status).toBe(403);

		// A member can delete their own note, not someone else's; an owner can delete anyone's.
		const adminNote = await (await send(`${apiPath}/threads/${thread.id}/notes`, { body: "Owner note" })).json<ThreadNote>();
		expect((await as(MEMBER, `${apiPath}/threads/${thread.id}/notes/${adminNote.id}`, { method: "DELETE" })).status).toBe(403);
		expect((await as(env.DEV_USER_EMAIL, `${apiPath}/threads/${thread.id}/notes/${note.id}`, { method: "DELETE" })).status).toBe(204);
		expect((await as(MEMBER, `${apiPath}/threads/${thread.id}/notes/${note.id}`, { method: "DELETE" })).status).toBe(404);
		expect((await get<ThreadDetail>(`${apiPath}/threads/${thread.id}`)).notes.map((n) => n.body)).toEqual(["Owner note"]);
	});

	it("mentions only people who can read the note", async () => {
		const { mb, apiPath, thread } = await setup();
		await share(mb.id);

		// A mention must name a member or an administrator, never a viewer.
		expect((await send(`${apiPath}/threads/${thread.id}/notes`, { body: "@viewer hello", mentions: [VIEWER] }, "POST", MEMBER)).status).toBe(400);
		expect(
			(await send(`${apiPath}/threads/${thread.id}/notes`, { body: "@stranger hello", mentions: ["stranger@example.test"] }, "POST", MEMBER)).status,
		).toBe(400);

		const created = await send(
			`${apiPath}/threads/${thread.id}/notes`,
			{ body: "@member and @admin, please look", mentions: [MEMBER.toUpperCase(), env.DEV_USER_EMAIL, MEMBER] },
			"POST",
			env.DEV_USER_EMAIL,
		);
		expect(created.status, await created.clone().text()).toBe(201);
		const note = await created.json<ThreadNote>();
		// Deduplicated and lower-cased, in the order they were named.
		expect(note.mentions).toEqual([MEMBER, env.DEV_USER_EMAIL]);

		// Mentions travel with the note, and a viewer still sees no notes at all.
		expect((await get<ThreadDetail>(`${apiPath}/threads/${thread.id}`, MEMBER)).notes.at(-1)!.mentions).toEqual([MEMBER, env.DEV_USER_EMAIL]);
		expect((await get<ThreadDetail>(`${apiPath}/threads/${thread.id}`, VIEWER)).notes).toEqual([]);
	});

	it("clears work assigned to someone who loses the mailbox or becomes a viewer", async () => {
		const { mb, apiPath, thread } = await setup();
		await share(mb.id);
		const assign = (to: string) => send(`${apiPath}/threads/${thread.id}/assign`, { to });

		expect((await assign(MEMBER)).status).toBe(200);
		expect((await send(`/api/admin/mailboxes/${mb.id}/members/${MEMBER}`, null, "DELETE")).status).toBe(204);
		expect((await get<ThreadDetail>(`${apiPath}/threads/${thread.id}`)).thread.assignedTo).toBeNull();

		expect((await assign(MEMBER)).status).toBe(400);
		expect((await getRegistry(env).setMember(mb.id, MEMBER, "viewer")).ok).toBe(true);
		expect((await send(`/api/admin/mailboxes/${mb.id}/members`, { email: MEMBER, role: "member" }, "PUT")).status).toBe(200);
		expect((await assign(MEMBER)).status).toBe(200);
		expect((await send(`/api/admin/mailboxes/${mb.id}/members`, { email: MEMBER, role: "viewer" }, "PUT")).status).toBe(200);
		expect((await get<ThreadDetail>(`${apiPath}/threads/${thread.id}`)).thread.assignedTo).toBeNull();
	});

	it("refuses an unknown conversation", async () => {
		const { apiPath } = await setup();
		expect((await send(`${apiPath}/threads/does-not-exist/assign`, { to: null })).status).toBe(404);
		expect((await send(`${apiPath}/threads/does-not-exist/notes`, { body: "Hi" })).status).toBe(404);
	});
});
