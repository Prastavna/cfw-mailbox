import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AuditEntry, Mailbox, ThreadDetail, ThreadPage } from "../shared/api";
import { handleInbound } from "../workers/email/inbound";
import { transport } from "../workers/email/outbound";
import { handleMcp } from "../workers/mcp";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { getRegistry } from "../workers/registry/RegistryDO";
import { eml, inbound, makeMailbox, PNG } from "./helpers";

type Rpc = { jsonrpc: "2.0"; id?: number; method: string; params?: unknown };

/** Extracts the JSON-RPC message from either a JSON body or an SSE stream. */
async function rpc(response: Response): Promise<any> {
	const text = await response.text();
	if (!text.trim()) return null;
	if (response.headers.get("content-type")?.includes("text/event-stream")) {
		const line = text.split("\n").find((l) => l.startsWith("data: "));
		if (!line) throw new Error(`No data line in SSE: ${text.slice(0, 200)}`);
		return JSON.parse(line.slice(6));
	}
	return JSON.parse(text);
}

async function call(message: Rpc, init: { env?: Env; headers?: Record<string, string> } = {}) {
	const response = await handleMcp(
		new Request("http://localhost/mcp", {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...init.headers },
			body: JSON.stringify(message),
		}),
		init.env ?? env,
	);
	return { response, message: await rpc(response) };
}

async function initialize(init: { env?: Env; headers?: Record<string, string> } = {}) {
	await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } }, init);
	// The client acknowledges; stateless servers may answer 202 with no body.
	await call({ jsonrpc: "2.0", method: "notifications/initialized" }, init);
}

async function tool(name: string, args: Record<string, unknown>, init: { env?: Env; headers?: Record<string, string> } = {}) {
	const { message } = await call({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }, init);
	return { isError: !!message.result?.isError, value: JSON.parse(message.result?.content?.[0]?.text ?? "null") };
}

let outbox: EmailMessageBuilder[] = [];
const realSend = transport.send;
beforeEach(() => {
	outbox = [];
	transport.send = async (_env, message) => {
		outbox.push(message);
		return { messageId: `<mcp-${outbox.length}@cfw.test>` };
	};
});
afterEach(() => {
	transport.send = realSend;
});

async function deliver(mailbox: Mailbox, options: Omit<Parameters<typeof eml>[0], "to">) {
	const { message, rejected } = inbound(eml({ to: mailbox.address, ...options }), mailbox.address);
	await handleInbound(message, env);
	expect(rejected).toEqual([]);
}

const ADMIN = env.ADMIN_EMAILS.split(",")[0]!;

async function tokenWith(scopes: string[], mailboxIds?: string[]): Promise<{ authorization: string }> {
	const response = await exports.default.fetch(
		new Request("http://localhost/api/tokens", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: "MCP test token", email: ADMIN, scopes, ...(mailboxIds ? { mailboxIds } : {}) }),
		}),
	);
	expect(response.status).toBe(201);
	const { token } = await response.json<{ token: string }>();
	return { authorization: `Bearer ${token}` };
}

describe("MCP", () => {
	it("writes audit rows for the actions the browser API records", async () => {
		const mb = await makeMailbox();
		await initialize();
		const label = await tool("create_label", { mailboxId: mb.id, name: "From MCP" });
		expect(label.isError).toBe(false);
		const filter = await tool("create_filter", { mailboxId: mb.id, query: "from:mcp-audit@example.test", actions: { star: true } });
		expect(filter.isError).toBe(false);

		await deliver(mb, { subject: "Audit me", text: "Hello" });
		const inbox = await (
			await exports.default.fetch(new Request(`http://localhost/api/mailboxes/${mb.id}/threads?label=INBOX`))
		).json<ThreadPage>();
		const thread = await (
			await exports.default.fetch(new Request(`http://localhost/api/mailboxes/${mb.id}/threads/${inbox.threads[0]!.id}`))
		).json<ThreadDetail>();
		const raw = await tool("get_raw_message", { mailboxId: mb.id, messageId: thread.messages[0]!.id });
		expect(raw.isError).toBe(false);

		const rows: AuditEntry[] = await getRegistry(env).listAudit(500);
		expect(rows.find((row) => row.action === "label.created" && row.target === label.value.id)).toMatchObject({
			actor: env.DEV_USER_EMAIL,
			detail: expect.objectContaining({ route: "mcp", mailboxId: mb.id }),
		});
		expect(rows.find((row) => row.action === "filter.created" && row.target === filter.value.filter.id)).toMatchObject({
			detail: expect.objectContaining({ route: "mcp", mailboxId: mb.id }),
		});
		expect(rows.find((row) => row.action === "mail.downloaded" && row.target === thread.messages[0]!.id)).toMatchObject({
			detail: expect.objectContaining({ route: "mcp", kind: "raw" }),
		});
	});

	it("charges the send budget for each MCP send", async () => {
		const mb = await makeMailbox();
		let charges = 0;
		const heavy = {
			limit: async () => {
				charges++;
				return { success: true };
			},
		};
		const mcpEnv = { ...env, HEAVY_LIMITER: heavy } as unknown as Env;
		await initialize({ env: mcpEnv });
		const sent = await tool(
			"send_email",
			{ mailboxId: mb.id, to: ["bob@else.test"], subject: "Budgeted", text: "Hello" },
			{ env: mcpEnv },
		);
		expect(sent.isError).toBe(false);
		expect(charges).toBe(1);
	});

	it("initializes and lists the user's mailboxes", async () => {
		await initialize();
		const { message } = await call({ jsonrpc: "2.0", id: 2, method: "tools/list" });
		const names = message.result.tools.map((t: { name: string }) => t.name);
		expect(names).toContain("list_mailboxes");
		expect(names).toContain("send_email");
		expect(names).toContain("search_threads");

		const mb = await makeMailbox();
		const { value, isError } = await tool("list_mailboxes", {});
		expect(isError).toBe(false);
		expect(value.map((m: { address: string }) => m.address)).toContain(mb.address);
	});

	it("creates and sends mail through the mailbox", async () => {
		const mb = await makeMailbox();
		await initialize();
		await getRegistry(env).setMember(mb.id, "writer@example.test", "member");
		const asWriter = { ...env, DEV_USER_EMAIL: "writer@example.test" } as Env;
		await initialize({ env: asWriter });

		const draft = await tool("create_draft", { mailboxId: mb.id, to: ["bob@else.test"], subject: "From MCP", text: "Hello" }, { env: asWriter });
		expect(draft.isError).toBe(false);
		expect(draft.value.draftId).toBeTruthy();

		const sent = await tool("send_draft", { mailboxId: mb.id, draftId: draft.value.draftId }, { env: asWriter });
		expect(sent.isError).toBe(false);
		expect(sent.value.status).toBe("queued");
		expect(outbox).toHaveLength(0); // undo-send window
	});

	it("sends once when send_email is retried with the same idempotencyKey", async () => {
		const mb = await makeMailbox();
		await initialize();
		const args = {
			mailboxId: mb.id,
			to: ["bob@else.test"],
			subject: "Send once from MCP",
			text: "Hello",
			idempotencyKey: "mcp-once",
		};
		const first = await tool("send_email", args);
		expect(first.isError).toBe(false);
		const second = await tool("send_email", args);
		expect(second.isError).toBe(false);
		expect(second.value.draftId).toBe(first.value.draftId);

		const queued = await (await exports.default.fetch(`http://localhost/api/mailboxes/${mb.id}/threads?label=OUTBOX`)).json<{ threads: unknown[] }>();
		expect(queued.threads).toHaveLength(1);
	});

	it("refuses writes for a viewer", async () => {
		const mb = await makeMailbox();
		await getRegistry(env).setMember(mb.id, "reader@example.test", "viewer");
		const asViewer = { ...env, DEV_USER_EMAIL: "reader@example.test" } as Env;
		await initialize({ env: asViewer });
		const read = await tool("list_threads", { mailboxId: mb.id }, { env: asViewer });
		expect(read.isError).toBe(false);
		const write = await tool("create_draft", { mailboxId: mb.id, to: ["bob@else.test"], subject: "No", text: "No" }, { env: asViewer });
		expect(write.isError).toBe(true);
		expect(String(write.value.error)).toMatch(/read-only/);
	});

	it("accepts a bearer token for command-line clients", async () => {
		const mb = await makeMailbox();
		const tokenEnv = { ...env, MCP_TOKEN: "test-mcp-token", MCP_USER_EMAIL: env.ADMIN_EMAILS.split(",")[0] } as Env;
		const auth = { authorization: "Bearer test-mcp-token" };
		await initialize({ env: tokenEnv, headers: auth });
		const { value, isError } = await tool("list_mailboxes", {}, { env: tokenEnv, headers: auth });
		expect(isError).toBe(false);
		expect(value.some((m: { address: string }) => m.address === mb.address)).toBe(true);
	});

	it("is mounted at /mcp and refuses anonymous access outside dev", async () => {
		const response = await exports.default.fetch(
			new Request("http://localhost/mcp", {
				method: "POST",
				headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "initialize",
					params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
				}),
			}),
		);
		expect(response.status).toBe(200);

		const accessEnv = { ...env, AUTH_MODE: "access", ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "aud" } as Env;
		const denied = await handleMcp(
			new Request("http://localhost/mcp", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
			}),
			accessEnv,
		);
		expect(denied.status).toBe(401);
	});

	it("lists saved contacts and mailing lists", async () => {
		const mb = await makeMailbox();
		const stub = getMailbox(env, mb.id);
		const contact = await stub.createSavedContact({
			name: "Alice Example",
			emails: ["alice@else.test"],
			company: "Example Co",
		});
		if (!contact.ok) throw new Error(contact.message);
		const group = await stub.createContactGroup({
			name: "Project team",
			members: [{ name: "Alice", address: "alice@else.test" }],
		});
		if (!group.ok) throw new Error(group.message);

		await initialize();

		const contacts = await tool("list_contacts", { mailboxId: mb.id, q: "alice" });
		expect(contacts.isError).toBe(false);
		expect(contacts.value).toHaveLength(1);
		expect(contacts.value[0]).toMatchObject({ name: "Alice Example", emails: ["alice@else.test"] });

		const groups = await tool("list_contact_groups", { mailboxId: mb.id });
		expect(groups.isError).toBe(false);
		expect(groups.value[0]).toMatchObject({ id: group.value.id, name: "Project team", memberCount: 1 });

		const one = await tool("get_contact_group", { mailboxId: mb.id, groupId: group.value.id });
		expect(one.isError).toBe(false);
		expect(one.value.members).toEqual([{ name: "Alice", address: "alice@else.test" }]);

		const missing = await tool("get_contact_group", { mailboxId: mb.id, groupId: "not-a-group" });
		expect(missing.isError).toBe(true);
		expect(missing.value.error).toMatch(/not found/);
	});

	it("creates a label and applies it to a conversation", async () => {
		const mb = await makeMailbox();
		await deliver(mb, { subject: "Label me", text: "Hello" });
		await initialize();

		const created = await tool("create_label", { mailboxId: mb.id, name: "Receipts", color: "#1a73e8" });
		expect(created.isError).toBe(false);
		expect(created.value).toMatchObject({ name: "Receipts", type: "user", color: "#1a73e8" });

		const inbox = await tool("list_threads", { mailboxId: mb.id, label: "INBOX" });
		expect(inbox.isError).toBe(false);
		const threadId = inbox.value.threads[0].id;

		const modified = await tool("modify_thread", { mailboxId: mb.id, threadId, addLabels: [created.value.id] });
		expect(modified.isError).toBe(false);

		const labelled = await tool("list_threads", { mailboxId: mb.id, label: "Receipts" });
		expect(labelled.isError).toBe(false);
		expect(labelled.value.threads.map((t: { id: string }) => t.id)).toContain(threadId);
	});

	it("lists filters and creates one with actions", async () => {
		const mb = await makeMailbox();
		await initialize();

		const created = await tool("create_filter", {
			mailboxId: mb.id,
			query: "from:news@example.test",
			actions: { archive: true, labelId: null, forwardTo: null },
		});
		expect(created.isError).toBe(false);
		expect(created.value.filter).toMatchObject({
			query: "from:news@example.test",
			enabled: true,
			position: 0,
			actions: { archive: true, markRead: false },
		});
		expect(created.value.applied).toBe(0);

		const listed = await tool("list_filters", { mailboxId: mb.id });
		expect(listed.isError).toBe(false);
		expect(listed.value[0]).toMatchObject({ id: created.value.filter.id, enabled: true, position: 0 });
	});

	it("reads attachments as text or base64 and returns raw mail", async () => {
		const mb = await makeMailbox();
		await deliver(mb, {
			subject: "Files",
			text: "See the files",
			messageId: "mcp-files@x.test",
			attachments: [
				{ filename: "notes.txt", mimeType: "text/plain", content: new TextEncoder().encode("hello attachment") },
				{ filename: "pixel.png", mimeType: "image/png", content: PNG },
			],
		});
		await initialize();

		const inbox = await tool("list_threads", { mailboxId: mb.id });
		const detail = await tool("get_thread", { mailboxId: mb.id, threadId: inbox.value.threads[0].id });
		expect(detail.isError).toBe(false);
		const message = detail.value.messages[0];
		const textAttachment = message.attachments.find((a: { filename: string }) => a.filename === "notes.txt");
		const imageAttachment = message.attachments.find((a: { filename: string }) => a.filename === "pixel.png");

		const listed = await tool("list_attachments", { mailboxId: mb.id, messageId: message.id });
		expect(listed.isError).toBe(false);
		expect(listed.value).toHaveLength(2);
		expect(listed.value[0]).toMatchObject({ id: textAttachment.id, filename: "notes.txt", mimeType: "text/plain" });

		const text = await tool("get_attachment", {
			mailboxId: mb.id,
			messageId: message.id,
			attachmentId: textAttachment.id,
		});
		expect(text.isError).toBe(false);
		expect(text.value).toMatchObject({ encoding: "text", content: "hello attachment" });

		const image = await tool("get_attachment", {
			mailboxId: mb.id,
			messageId: message.id,
			attachmentId: imageAttachment.id,
		});
		expect(image.isError).toBe(false);
		expect(image.value).toMatchObject({ encoding: "base64", mimeType: "image/png" });
		expect(image.value.content).toBe(btoa(String.fromCharCode(...PNG)));

		const raw = await tool("get_raw_message", { mailboxId: mb.id, messageId: message.id });
		expect(raw.isError).toBe(false);
		expect(raw.value.source).toBe("raw");
		expect(raw.value.text).toContain("Subject: Files");
	});

	it("uploads an attachment to a draft, and refuses another mailbox's draft", async () => {
		const mb = await makeMailbox();
		const other = await makeMailbox();
		await initialize();

		const draft = await tool("create_draft", { mailboxId: mb.id, to: ["bob@else.test"], subject: "With file", text: "Hello" });
		expect(draft.isError).toBe(false);

		const added = await tool("add_attachment", {
			mailboxId: mb.id,
			draftId: draft.value.draftId,
			filename: "report.txt",
			mimeType: "text/plain",
			content: btoa("draft bytes"),
		});
		expect(added.isError).toBe(false);
		expect(added.value).toMatchObject({ filename: "report.txt", mimeType: "text/plain", size: 11 });

		const saved = await getMailbox(env, mb.id).getDraft(draft.value.draftId);
		expect(saved?.attachments).toHaveLength(1);
		expect(saved?.attachments[0]).toMatchObject({ id: added.value.id, filename: "report.txt" });

		const outside = await tool("create_draft", { mailboxId: other.id, to: ["bob@else.test"], subject: "Other", text: "Other" });
		const refused = await tool("add_attachment", {
			mailboxId: mb.id,
			draftId: outside.value.draftId,
			filename: "stolen.txt",
			content: btoa("no"),
		});
		expect(refused.isError).toBe(true);
		expect(refused.value.error).toMatch(/Draft .* not found/);
	});

	it("names the missing scope and refuses mailboxes outside a token", async () => {
		const mb = await makeMailbox();
		const other = await makeMailbox();
		const reader = await tokenWith(["mail:read"]);
		await initialize({ headers: reader });

		const read = await tool("list_contacts", { mailboxId: mb.id }, { headers: reader });
		expect(read.isError).toBe(false);

		const write = await tool("create_label", { mailboxId: mb.id, name: "Denied" }, { headers: reader });
		expect(write.isError).toBe(true);
		expect(write.value.error).toMatch(/mail:organize/);

		const missing = await tool("list_contacts", { mailboxId: "nowhere" }, { headers: reader });
		expect(missing.isError).toBe(true);
		expect(missing.value.error).toMatch(/"nowhere" not found/);

		const scoped = await tokenWith(["mail:read"], [other.id]);
		await initialize({ headers: scoped });
		const outside = await tool("list_contacts", { mailboxId: mb.id }, { headers: scoped });
		expect(outside.isError).toBe(true);
		expect(outside.value.error).toMatch(/not assigned to this token/);
	});
});
