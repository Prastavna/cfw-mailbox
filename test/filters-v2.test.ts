import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CreateApiTokenResponse, MailFilter, ThreadPage } from "../shared/api";
import { handleInbound } from "../workers/email/inbound";
import { transport } from "../workers/email/outbound";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { getRegistry } from "../workers/registry/RegistryDO";
import { eml, inbound, makeMailbox } from "./helpers";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();

const FAILED = ["Authentication-Results: mx.cloudflare.net; spf=fail; dkim=none; dmarc=fail"];

async function setup() {
	const mb = await makeMailbox();
	const api = `/api/mailboxes/${mb.id}`;
	const deliver = async (opts: Omit<Parameters<typeof eml>[0], "to">) => {
		const { message } = inbound(eml({ to: mb.address, ...opts }), mb.address);
		await handleInbound(message, env);
	};
	const subjects = async (label: string) => (await get<ThreadPage>(`${api}/threads?label=${label}`)).threads.map((t) => t.subject).sort();
	const filter = (query: string, actions: Record<string, unknown>) =>
		send(`${api}/filters`, { query, actions }).then((res) => res as Response);
	return { mb, api, deliver, subjects, filter };
}

/** Everything handed to Email Service during a test. */
let outbox: EmailMessageBuilder[] = [];
const realSend = transport.send;

beforeEach(() => {
	outbox = [];
	transport.send = async (_env, message) => {
		outbox.push(message);
		return { messageId: `<sent-${outbox.length}@cfw.test>` };
	};
});
afterEach(() => {
	transport.send = realSend;
});

describe("never-spam filters", () => {
	it("lifts an authentication failure but not a block", async () => {
		const { api, deliver, subjects, filter } = await setup();
		const res = await filter("from:friend@sender.test", { neverSpam: true });
		expect(res.status).toBe(201);
		expect((await res.json<{ filter: MailFilter }>()).filter.actions).toMatchObject({ neverSpam: true, forwardTo: null });

		await deliver({ subject: "Friend", messageId: "ns1@x.test", from: "Friend <friend@sender.test>", extraHeaders: FAILED });
		expect(await subjects("INBOX")).toEqual(["Friend"]);
		expect(await subjects("SPAM")).toEqual([]);

		// A block is an explicit decision, so even a matching never-spam rule can't undo it.
		expect((await send(`${api}/blocked-senders`, { value: "enemy@sender.test" })).status).toBe(201);
		await filter("from:enemy@sender.test", { neverSpam: true });
		await deliver({ subject: "Enemy", messageId: "ns2@x.test", from: "Enemy <enemy@sender.test>", extraHeaders: FAILED });
		expect(await subjects("SPAM")).toEqual(["Enemy"]);
	});

	it("refuses a filter with no action and an invalid forwarding address", async () => {
		const { filter } = await setup();
		expect((await filter("from:nobody@sender.test", {})).status).toBe(400);
		expect((await filter("from:nobody@sender.test", { forwardTo: "not an address", neverSpam: true })).status).toBe(400);
	});
});

describe("forwarding filters", () => {
	it("forwards a copy with the original body and attachment", async () => {
		const { mb, deliver, filter } = await setup();
		expect((await filter("from:news@example.test", { forwardTo: "Archive@Else.Test" })).status).toBe(201);

		await deliver({
			subject: "Weekly news",
			messageId: "fw1@x.test",
			from: "News <news@example.test>",
			text: "The news in plain text.",
			attachments: [{ filename: "note.txt", mimeType: "text/plain", content: new TextEncoder().encode("attached") }],
		});

		expect(outbox).toHaveLength(1);
		expect(outbox[0]).toMatchObject({
			from: { name: mb.displayName, email: mb.address },
			to: ["archive@else.test"],
			subject: "Fwd: Weekly news",
		});
		expect(outbox[0]!.text).toContain("The news in plain text.");
		expect(outbox[0]!.attachments).toHaveLength(1);
	});

	it("does not forward to an address this deployment delivers locally", async () => {
		const { mb, deliver, filter } = await setup();
		expect((await filter("from:news@example.test", { forwardTo: mb.address })).status).toBe(201);
		await deliver({ subject: "Again", messageId: "fw2@x.test", from: "News <news@example.test>", text: "Hi" });
		expect(outbox).toHaveLength(0);
	});

	it("counts forwarding as an action and leaves old mail alone", async () => {
		const { deliver, filter, subjects } = await setup();
		await deliver({ subject: "Old", messageId: "fw3@x.test", from: "News <news@example.test>", text: "Old news" });
		expect((await filter("from:news@example.test", { forwardTo: "archive@else.test" })).status).toBe(201);
		expect(outbox).toHaveLength(0);
		expect(await subjects("INBOX")).toEqual(["Old"]);
	});

	it("does not forward from a rule with no recorded author, and pauses it on a membership change", async () => {
		const { mb, api, deliver } = await setup();
		await runInDurableObject(getMailbox(env, mb.id), (_instance, state) => {
			state.storage.sql.exec(
				`INSERT INTO filters (id, query, actions, enabled, position, created_at, created_by)
				 VALUES ('legacy-forward', 'from:news@example.test', '{"forwardTo":"archive@else.test"}', 1, 0, ?, NULL)`,
				Date.now(),
			);
		});

		// No author means no role to re-check at delivery time, so nothing goes out.
		await deliver({ subject: "Legacy", messageId: "fw6@x.test", from: "News <news@example.test>", text: "Hi" });
		expect(outbox).toHaveLength(0);

		const member = `member-${crypto.randomUUID().slice(0, 8)}@else.test`;
		expect((await getRegistry(env).setMember(mb.id, member, "member")).ok).toBe(true);
		expect((await call(`/api/mailboxes/${mb.id}/members/${encodeURIComponent(member)}`, { method: "DELETE" })).status).toBe(204);
		const filters = await get<MailFilter[]>(`${api}/filters`);
		expect(filters.find((filter) => filter.id === "legacy-forward")).toMatchObject({ enabled: false, actions: { forwardTo: null } });
	});

	it("stops a removed member's forwarding rule", async () => {
		const { mb, api, deliver } = await setup();
		const member = `member-${crypto.randomUUID().slice(0, 8)}@else.test`;
		expect((await getRegistry(env).setMember(mb.id, member, "member")).ok).toBe(true);
		const token = (
			await (
				await send("/api/tokens", {
					name: "Member filters",
					email: member,
					scopes: ["mail:organize", "mailboxes:manage"],
					mailboxIds: [mb.id],
				})
			).json<CreateApiTokenResponse>()
		).token;

		const created = await call(`${api}/filters`, {
			method: "POST",
			headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
			body: JSON.stringify({ query: "from:news@example.test", actions: { forwardTo: "archive@else.test" } }),
		});
		expect(created.status).toBe(201);
		const filterId = (await created.json<{ filter: MailFilter }>()).filter.id;

		await deliver({ subject: "Before removal", messageId: "fw4@x.test", from: "News <news@example.test>", text: "Hi" });
		expect(outbox).toHaveLength(1);

		// Losing membership pauses the rule and removes its external destination.
		expect((await call(`/api/admin/mailboxes/${mb.id}/members/${encodeURIComponent(member)}`, { method: "DELETE" })).status).toBe(204);
		const filters = await get<MailFilter[]>(`${api}/filters`);
		expect(filters.find((f) => f.id === filterId)).toMatchObject({ enabled: false, actions: { forwardTo: null } });

		outbox = [];
		await deliver({ subject: "After removal", messageId: "fw5@x.test", from: "News <news@example.test>", text: "Hi" });
		expect(outbox).toHaveLength(0);
	});
});
