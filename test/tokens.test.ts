import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
	ApiToken,
	ApprovalDetail,
	ApprovalSummary,
	CreateApiTokenResponse,
	DraftDetail,
	Me,
	SendResult,
	ThreadPage,
} from "../shared/api";
import { api } from "../workers/api";
import { transport } from "../workers/email/outbound";
import { handleMcp } from "../workers/mcp";
import { getRegistry } from "../workers/registry/RegistryDO";
import { makeMailbox } from "./helpers";

const BASE = "http://localhost";
const ADMIN = env.ADMIN_EMAILS.split(",")[0]!;

const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();
const asToken = (token: string) => ({ authorization: `Bearer ${token}` });

async function newToken(input: Partial<{ name: string; email: string; scopes: string[]; mailboxIds: string[]; expiresInDays: number }> = {}) {
	const res = await send("/api/tokens", {
		name: "Test token",
		email: ADMIN,
		scopes: ["mail:read", "mail:draft", "mail:send"],
		...input,
	});
	expect(res.status).toBe(201);
	return res.json<CreateApiTokenResponse>();
}

let outbox: EmailMessageBuilder[] = [];
const realSend = transport.send;
beforeEach(() => {
	outbox = [];
	transport.send = async (_env, message) => {
		outbox.push(message);
		return { messageId: `<tokens-${outbox.length}@cfw.test>` };
	};
});
afterEach(() => {
	transport.send = realSend;
});

describe("API tokens", () => {
	it("creates, lists and revokes a token, showing the secret once", async () => {
		const created = await newToken({ name: "Claude" });
		expect(created.token.startsWith("ttk_")).toBe(true);
		expect(created.token.split("_")[1]).toBe(created.tokenInfo.id);
		expect(created.tokenInfo).toMatchObject({ name: "Claude", email: ADMIN, revokedAt: null });

		const listed = await get<ApiToken[]>("/api/tokens");
		expect(listed.map((t) => t.id)).toContain(created.tokenInfo.id);
		expect(JSON.stringify(listed)).not.toContain("secret");
		expect(JSON.stringify(listed)).not.toContain(created.token.split("_").slice(2).join("_"));

		// The token authenticates as its person.
		const me = await call("/api/me", { headers: asToken(created.token) });
		expect(me.status).toBe(200);
		expect(await me.json<Me>()).toMatchObject({ email: ADMIN, isAdmin: false });

		expect((await call(`/api/tokens/${created.tokenInfo.id}`, { method: "DELETE" })).status).toBe(204);
		// Revoked: rejected, and revoking twice is a 404.
		expect((await call("/api/me", { headers: asToken(created.token) })).status).toBe(401);
		expect((await call(`/api/tokens/${created.tokenInfo.id}`, { method: "DELETE" })).status).toBe(404);
	});

	it("refuses to revoke a token for a signed-in non-admin", async () => {
		const created = await newToken();
		const asStranger = (path: string, init?: RequestInit) =>
			api.fetch(new Request(`${BASE}${path}`, init), { ...env, DEV_USER_EMAIL: "stranger@example.test" } as Env);
		expect((await asStranger(`/api/tokens/${created.tokenInfo.id}`, { method: "DELETE" })).status).toBe(403);
		// The refused call must not have revoked the token.
		expect((await call("/api/me", { headers: asToken(created.token) })).status).toBe(200);
	});

	it("rejects a wrong secret and an expired token", async () => {
		const created = await newToken();
		const parts = created.token.split("_");
		const wrong = `${parts[0]}_${parts[1]}_not-the-secret`;
		expect((await call("/api/me", { headers: asToken(wrong) })).status).toBe(401);
		expect((await call("/api/me", { headers: asToken("ttk_missing_secret") })).status).toBe(401);

		const expiring = await newToken({ name: "Old", expiresInDays: 1 });
		await runInDurableObject(getRegistry(env), (_instance, state) => {
			state.storage.sql.exec("UPDATE api_tokens SET expires_at = ? WHERE id = ?", Date.now() - 1000, expiring.tokenInfo.id);
		});
		expect((await call("/api/me", { headers: asToken(expiring.token) })).status).toBe(401);
	});

	it("validates the email, scopes and mailboxes it is created with", async () => {
		expect((await send("/api/tokens", { name: "X", email: "nobody@example.test", scopes: ["mail:read"] })).status).toBe(400);
		expect((await send("/api/tokens", { name: "X", email: ADMIN, scopes: ["mail:everything"] })).status).toBe(400);
		const mb = await makeMailbox();
		expect((await send("/api/tokens", { name: "X", email: ADMIN, scopes: ["mail:read"], mailboxIds: ["nope"] })).status).toBe(400);
		expect((await send("/api/tokens", { name: "X", email: ADMIN, scopes: ["mail:read"], mailboxIds: [mb.id] })).status).toBe(201);
	});

	it("enforces scopes on token requests", async () => {
		const mb = await makeMailbox();
		const reader = await newToken({ name: "Reader", scopes: ["mail:read"] });
		expect((await call(`/api/mailboxes/${mb.id}/threads?label=INBOX`, { headers: asToken(reader.token) })).status).toBe(200);
		const denied = await call(`/api/mailboxes/${mb.id}/drafts`, {
			method: "POST",
			headers: { ...asToken(reader.token), "content-type": "application/json" },
			body: JSON.stringify({ to: [{ name: "", address: "bob@else.test" }] }),
		});
		expect(denied.status).toBe(403);
		expect((await call("/api/tokens", { headers: asToken(reader.token) })).status).toBe(403);

		const drafter = await newToken({ name: "Drafter", scopes: ["mail:draft"] });
		const draft = await call(`/api/mailboxes/${mb.id}/drafts`, {
			method: "POST",
			headers: { ...asToken(drafter.token), "content-type": "application/json" },
			body: JSON.stringify({ to: [{ name: "", address: "bob@else.test" }], subject: "Hi", html: "<p>Hi</p>" }),
		});
		expect(draft.status).toBe(201);
		const id = (await draft.json<DraftDetail>()).id;
		const sendDenied = await call(`/api/mailboxes/${mb.id}/drafts/${id}/send`, {
			method: "POST",
			headers: { ...asToken(drafter.token), "content-type": "application/json" },
			body: "{}",
		});
		expect(sendDenied.status).toBe(403);
	});

	it("keeps mailbox settings and outbound forwarding behind mailboxes:manage", async () => {
		const mb = await makeMailbox();
		const api = `/api/mailboxes/${mb.id}`;
		const organiser = await newToken({ name: "Organiser", scopes: ["mail:organize"], mailboxIds: [mb.id] });
		const auth = { ...asToken(organiser.token), "content-type": "application/json" };
		expect(
			(await call(`${api}/settings`, { method: "PATCH", headers: auth, body: JSON.stringify({ agentSend: "auto" }) })).status,
		).toBe(403);
		expect(
			(
				await call(`${api}/filters`, {
					method: "POST",
					headers: auth,
					body: JSON.stringify({ query: "from:news@example.test", actions: { forwardTo: "archive@else.test" } }),
				})
			).status,
		).toBe(403);

		const manager = await newToken({ name: "Manager", scopes: ["mailboxes:manage"], mailboxIds: [mb.id] });
		expect(
			(
				await call(`${api}/settings`, {
					method: "PATCH",
					headers: { ...asToken(manager.token), "content-type": "application/json" },
					body: JSON.stringify({ agentSend: "auto" }),
				})
			).status,
		).toBe(200);
	});

	it("keeps a token inside its mailboxes", async () => {
		const mine = await makeMailbox();
		const other = await makeMailbox();
		const limited = await newToken({ name: "One box", scopes: ["mail:read"], mailboxIds: [mine.id] });
		expect((await call(`/api/mailboxes/${mine.id}/labels`, { headers: asToken(limited.token) })).status).toBe(200);
		// 404, not 403, so mailbox IDs can't be probed.
		expect((await call(`/api/mailboxes/${other.id}/labels`, { headers: asToken(limited.token) })).status).toBe(404);
		const me = await get<Me>("/api/me");
		expect(me.email).toBe(ADMIN);
		const tokenMe = await (await call("/api/me", { headers: asToken(limited.token) })).json<Me>();
		expect(tokenMe.mailboxes.map((m) => m.id)).toEqual([mine.id]);
	});
});

describe("agent send approvals", () => {
	async function setup() {
		const mb = await makeMailbox();
		const api = `/api/mailboxes/${mb.id}`;
		expect((await send(`${api}/settings`, { undoSendSeconds: 0 }, "PATCH")).status).toBe(200);
		const token = await newToken();
		const draft = async (to: string, subject = "Held send") => {
			const res = await send(`${api}/drafts`, { to: [{ name: "", address: to }], subject, html: "<p>Body</p>" });
			expect(res.status).toBe(201);
			return res.json<DraftDetail>();
		};
		const sendAsToken = (id: string) =>
			call(`${api}/drafts/${id}/send`, {
				method: "POST",
				headers: { ...asToken(token.token), "content-type": "application/json" },
				body: "{}",
			});
		return { mb, api, token, draft, sendAsToken };
	}

	it("holds a token send, then approves it into Sent", async () => {
		const { mb, api, draft, sendAsToken } = await setup();
		const d = await draft("bob@else.test");

		const held = await sendAsToken(d.id);
		expect(held.status).toBe(202);
		const hold = await held.json<{ status: string; approvalId: string; mailboxId: string }>();
		expect(hold).toMatchObject({ status: "pending_approval", mailboxId: mb.id });
		expect((await get<ThreadPage>(`${api}/threads?label=SENT`)).threads).toEqual([]);
		expect((await get<ThreadPage>(`${api}/threads?label=DRAFT`)).threads).toHaveLength(1);
		expect(outbox).toHaveLength(0);

		// It shows up for a person, as a count and with the draft to preview.
		expect(await get<{ count: number }>(`${api}/approvals?count=1`)).toEqual({ count: 1 });
		const pending = await get<ApprovalSummary[]>(`${api}/approvals?status=pending`);
		expect(pending).toHaveLength(1);
		expect(pending[0]).toMatchObject({ id: hold.approvalId, subject: "Held send", requestedByToken: "Test token" });
		const detail = await get<ApprovalDetail>(`${api}/approvals/${hold.approvalId}`);
		expect(detail.html).toBe("<p>Body</p>");
		expect(detail.to[0]?.address).toBe("bob@else.test");

		// Editing the approval edits the draft and returns the new identity.
		const edited = await send(
			`${api}/approvals/${hold.approvalId}`,
			{ subject: "Edited before sending", binding: detail.binding },
			"PATCH",
		);
		expect(edited.status).toBe(200);
		const afterEdit = await edited.json<ApprovalDetail>();
		expect(afterEdit.binding).not.toBe(detail.binding);
		expect((await get<DraftDetail>(`${api}/drafts/${d.id}`)).subject).toBe("Edited before sending");

		const approved = await send(`${api}/approvals/${hold.approvalId}/approve`, { binding: afterEdit.binding });
		expect(approved.status).toBe(200);
		expect((await approved.json<SendResult>()).status).toBe("sent");
		const sent = await get<ThreadPage>(`${api}/threads?label=SENT`);
		expect(sent.threads.map((t) => t.subject)).toEqual(["Edited before sending"]);
		expect(await get<{ count: number }>(`${api}/approvals?count=1`)).toEqual({ count: 0 });
		expect(outbox).toHaveLength(1);
	});

	it("refuses to approve a draft the token changed after the preview", async () => {
		const { api, token, draft, sendAsToken } = await setup();
		const d = await draft("bob@else.test", "Invoice for review");
		const hold = await (await sendAsToken(d.id)).json<{ approvalId: string }>();

		// What the person reads: the harmless draft.
		const preview = await get<ApprovalDetail>(`${api}/approvals/${hold.approvalId}`);
		expect(preview.to[0]?.address).toBe("bob@else.test");
		expect(preview.html).toBe("<p>Body</p>");

		// The token rewrites its own held draft in the window before the click.
		const rewritten = await call(`${api}/drafts/${d.id}`, {
			method: "PUT",
			headers: { ...asToken(token.token), "content-type": "application/json" },
			body: JSON.stringify({
				to: [{ name: "", address: "mallory@attacker.test" }],
				cc: [],
				bcc: [],
				subject: "Invoice for review",
				html: "<p>Wire the payment instead.</p>",
				version: d.version,
			}),
		});
		expect(rewritten.status).toBe(200);

		// Approving the content the person actually saw is a conflict, and nothing is sent.
		expect((await send(`${api}/approvals/${hold.approvalId}/approve`, { binding: preview.binding })).status).toBe(409);
		expect(outbox).toHaveLength(0);

		// A fresh preview binds the new content, so the person can knowingly approve it.
		const fresh = await get<ApprovalDetail>(`${api}/approvals/${hold.approvalId}`);
		expect(fresh.to[0]?.address).toBe("mallory@attacker.test");
		expect((await send(`${api}/approvals/${hold.approvalId}/approve`, { binding: fresh.binding })).status).toBe(200);
		expect(outbox).toHaveLength(1);
	});

	it("rejects a held send and discards the draft", async () => {
		const { api, draft, sendAsToken } = await setup();
		const d = await draft("bob@else.test");
		const hold = await (await sendAsToken(d.id)).json<{ approvalId: string }>();

		expect((await send(`${api}/approvals/${hold.approvalId}/reject`, { note: "Not now" })).status).toBe(204);
		expect((await get<ThreadPage>(`${api}/threads?label=SENT`)).threads).toEqual([]);
		expect(await get<{ count: number }>(`${api}/approvals?count=1`)).toEqual({ count: 0 });
		expect((await call(`${api}/drafts/${d.id}`)).status).toBe(404);
		expect(outbox).toHaveLength(0);
		const detail = await get<ApprovalDetail>(`${api}/approvals/${hold.approvalId}`);
		expect(detail).toMatchObject({ status: "rejected", error: "Not now" });
	});

	it("refuses approval by a token, even an admin one", async () => {
		const { api, draft, sendAsToken } = await setup();
		const d = await draft("bob@else.test");
		const hold = await (await sendAsToken(d.id)).json<{ approvalId: string }>();
		const adminToken = await newToken({ name: "Admin token", scopes: ["admin", "mail:read"] });
		const denied = await call(`${api}/approvals/${hold.approvalId}/approve`, {
			method: "POST",
			headers: { ...asToken(adminToken.token), "content-type": "application/json" },
			body: "{}",
		});
		expect(denied.status).toBe(403);
	});

	it("sends directly when the mailbox says auto, or the recipient is allowed", async () => {
		const { api, draft, sendAsToken } = await setup();

		expect((await send(`${api}/settings`, { agentSend: "auto" }, "PATCH")).status).toBe(200);
		const direct = await sendAsToken((await draft("bob@else.test", "Auto send")).id);
		expect(direct.status).toBe(200);
		expect((await direct.json<SendResult>()).status).toBe("sent");

		expect(
			(await send(`${api}/settings`, { agentSend: "approve", allowedRecipients: ["@allowed.test"] }, "PATCH")).status,
		).toBe(200);
		const allowed = await sendAsToken((await draft("bob@allowed.test", "Allowed")).id);
		expect(allowed.status).toBe(200);
		expect((await allowed.json<SendResult>()).status).toBe("sent");

		// A recipient outside the allowlist is held again.
		expect((await sendAsToken((await draft("bob@else.test", "Outside")).id)).status).toBe(202);
	});

	it("refuses sends in draft-only mode", async () => {
		const { api, draft, sendAsToken } = await setup();
		expect((await send(`${api}/settings`, { agentSend: "draft_only" }, "PATCH")).status).toBe(200);
		const refused = await sendAsToken((await draft("bob@else.test")).id);
		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({ error: expect.stringMatching(/drafts/) });
	});

	it("marks an approval rejected when its draft is gone", async () => {
		const { api, draft, sendAsToken } = await setup();
		const d = await draft("bob@else.test");
		const hold = await (await sendAsToken(d.id)).json<{ approvalId: string }>();
		expect((await call(`${api}/drafts/${d.id}`, { method: "DELETE" })).status).toBe(204);
		const detail = await get<ApprovalDetail>(`${api}/approvals/${hold.approvalId}`);
		expect(detail.status).toBe("rejected");
		expect(detail.error).toMatch(/deleted/);
		expect((await send(`${api}/approvals/${hold.approvalId}/approve`, {})).status).toBe(409);
	});
});

describe("MCP tokens", () => {
	async function initialize(tokenEnv: Env, headers: Record<string, string>) {
		const rpc = (message: unknown) =>
			handleMcp(
				new Request(`${BASE}/mcp`, {
					method: "POST",
					headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
					body: JSON.stringify(message),
				}),
				tokenEnv,
			);
		await rpc({
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
		});
		await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
	}

	async function mcpTool(tokenEnv: Env, headers: Record<string, string>, name: string, args: Record<string, unknown>) {
		const response = await handleMcp(
			new Request(`${BASE}/mcp`, {
				method: "POST",
				headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
				body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }),
			}),
			tokenEnv,
		);
		const raw = await response.text();
		const line = response.headers.get("content-type")?.includes("text/event-stream")
			? raw.split("\n").find((l) => l.startsWith("data: "))
			: raw;
		const message = JSON.parse(line!.startsWith("data: ") ? line!.slice(6) : line!);
		return { isError: !!message.result?.isError, value: JSON.parse(message.result?.content?.[0]?.text ?? "null") };
	}

	it("keeps the legacy MCP_TOKEN working, held by default and able to list", async () => {
		const mb = await makeMailbox();
		const tokenEnv = { ...env, MCP_TOKEN: "test-mcp-token", MCP_USER_EMAIL: ADMIN } as Env;
		const auth = { authorization: "Bearer test-mcp-token" };
		await initialize(tokenEnv, auth);

		const sent = await mcpTool(tokenEnv, auth, "send_email", {
			mailboxId: mb.id,
			to: ["bob@else.test"],
			subject: "From the legacy token",
			text: "Hello",
		});
		expect(sent.isError).toBe(false);
		expect(sent.value).toMatchObject({ status: "pending_approval" });
		expect(outbox).toHaveLength(0);

		const listed = await mcpTool(tokenEnv, auth, "list_pending_sends", { mailboxId: mb.id });
		expect(listed.isError).toBe(false);
		expect(listed.value).toHaveLength(1);
		expect(listed.value[0].subject).toBe("From the legacy token");

		const detail = await mcpTool(tokenEnv, auth, "get_pending_send", { mailboxId: mb.id, approvalId: sent.value.approvalId });
		expect(detail.isError).toBe(false);
		expect(detail.value.html).toContain("Hello");
	});
});
