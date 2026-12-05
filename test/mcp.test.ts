import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { transport } from "../workers/email/outbound";
import { handleMcp } from "../workers/mcp";
import { getRegistry } from "../workers/registry/RegistryDO";
import { makeMailbox } from "./helpers";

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

describe("MCP", () => {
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
});
