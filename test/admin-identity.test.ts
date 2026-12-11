import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { DirectoryUsers, Mailbox, MailboxSettings, Member } from "../shared/api";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { getRegistry } from "../workers/registry/RegistryDO";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();

async function mailboxWithOwner(ownerEmail: string): Promise<Mailbox> {
	const domain = `a${crypto.randomUUID().slice(0, 8)}.test`;
	expect((await send("/api/admin/domains", { domain })).status).toBe(201);
	const created = await send("/api/admin/mailboxes", {
		address: `team@${domain}`,
		displayName: "Team",
		ownerEmail,
	});
	expect(created.status).toBe(201);
	return created.json<Mailbox>();
}

describe("directory admins and users", () => {
	it("grants and revokes a registry admin, and refuses to revoke an ADMIN_EMAILS entry", async () => {
		const email = `admin-${crypto.randomUUID().slice(0, 8)}@else.test`;
		const grant = await send(`/api/admin/users/${encodeURIComponent(email)}/admin`, {});
		expect(grant.status).toBe(201);
		let users = await get<DirectoryUsers>("/api/admin/users");
		expect(users.users.find((user) => user.email === email)).toMatchObject({ isAdmin: true, bootstrapAdmin: false });

		expect((await call(`/api/admin/users/${encodeURIComponent(email)}/admin`, { method: "DELETE" })).status).toBe(204);
		users = await get<DirectoryUsers>("/api/admin/users");
		// With no mailbox, token or extension row left, the person leaves the directory.
		expect(users.users.find((user) => user.email === email)).toBeUndefined();

		// The dev user is an ADMIN_EMAILS entry, so the app cannot remove it.
		expect((await call("/api/admin/users/admin%40example.test/admin", { method: "DELETE" })).status).toBe(409);
	});

	it("lists people with their mailbox roles and tokens", async () => {
		const owner = `owner-${crypto.randomUUID().slice(0, 8)}@else.test`;
		const mailbox = await mailboxWithOwner(owner);
		const users = await get<DirectoryUsers>("/api/admin/users");
		const row = users.users.find((user) => user.email === owner)!;
		expect(row.mailboxes).toEqual([expect.objectContaining({ id: mailbox.id, address: mailbox.address, role: "owner" })]);
		expect(row.tokenCount).toBe(0);
	});
});

describe("mailbox display names and members", () => {
	it("renames a mailbox without changing its address or ID", async () => {
		const mailbox = await mailboxWithOwner("owner@else.test");
		const res = await send(`/api/admin/mailboxes/${mailbox.id}`, { displayName: "Renamed team" }, "PATCH");
		expect(res.status).toBe(200);
		expect(await res.json<Mailbox>()).toMatchObject({ id: mailbox.id, address: mailbox.address, displayName: "Renamed team" });
	});

	it("lets an owner add and remove members, and keeps at least one owner", async () => {
		const owner = "owner@else.test";
		const mailbox = await mailboxWithOwner(owner);
		const api = `/api/mailboxes/${mailbox.id}/members`;

		// The single registry owner cannot be demoted by this route.
		expect((await send(`${api}/${encodeURIComponent(owner)}`, { role: "member" }, "PUT")).status).toBe(409);

		const second = "second@else.test";
		expect((await send(`${api}/${encodeURIComponent(second)}`, { role: "owner" }, "PUT")).status).toBe(200);
		let members = await get<Member[]>(api);
		expect(members.map((member) => [member.userEmail, member.role])).toEqual([
			[owner, "owner"],
			[second, "owner"],
		]);

		expect((await call(`${api}/${encodeURIComponent(second)}`, { method: "DELETE" })).status).toBe(204);
		members = await get<Member[]>(api);
		expect(members.map((member) => member.userEmail)).toEqual([owner]);

		// The last owner is protected.
		expect((await call(`${api}/${encodeURIComponent(owner)}`, { method: "DELETE" })).status).toBe(409);
	});
});

describe("per-user writing identity", () => {
	it("stores a signature per person and falls back to the mailbox settings", async () => {
		const mailbox = await mailboxWithOwner("owner@else.test");
		const api = `/api/mailboxes/${mailbox.id}`;
		const saved = await send(`${api}/settings`, { signature: "Mine", defaultFrom: null }, "PATCH");
		expect(saved.status).toBe(200);
		expect((await get<MailboxSettings>(`${api}/settings`)).signature).toBe("Mine");

		const stub = getMailbox(env, mailbox.id);
		// The mailbox defaults do not change.
		expect((await stub.getSettings()).signature).not.toBe("Mine");
		// Another person still sees the mailbox default.
		expect((await stub.getSettings("other@else.test")).signature).not.toBe("Mine");

		await stub.updateUserIdentity("other@else.test", { signature: "Theirs" });
		expect((await stub.getSettings("other@else.test")).signature).toBe("Theirs");
		expect((await getRegistry(env).getMailbox(mailbox.id))?.displayName).toBe("Team");
	});
});
