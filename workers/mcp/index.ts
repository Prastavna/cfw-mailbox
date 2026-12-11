import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { EmailAddress, Mailbox, Scope, ThreadDetail, ThreadSummary } from "../../shared/api";
import { isValidAddress, normalizeAddress } from "../../shared/address";
import { APP_VERSION } from "../../shared/version";
import { authenticateRequest, canUseMailbox, hasScope, isAdminForMailboxes, isAgent, type Principal } from "../auth/principal";
import { HttpError } from "../lib/http";
import { sendDraftAs } from "../mailbox/agent-send";
import { getMailbox } from "../mailbox/MailboxDO";
import { parseIdempotencyKey, runIdempotent } from "../mailbox/idempotency";
import { getRegistry } from "../registry/RegistryDO";
import { rateLimit } from "../api/common";

/**
 * The MCP endpoint at `/mcp`: read, search, draft and send mail from Claude
 * Code, Cursor and other Model Context Protocol clients.
 *
 * Authentication is the regular Cloudflare Access identity (a browser or a
 * client that can present the Access JWT), an API token (`ttk_…`), or the
 * legacy `Authorization: Bearer $MCP_TOKEN` for command-line clients. Tool
 * calls go through the same registry checks as the HTTP API, so a read-only
 * viewer cannot send or change anything, and a token only reaches its scopes
 * and mailboxes.
 */

type ToolResult = { content: { type: "text"; text: string }[]; isError?: true };

const text = (value: unknown): ToolResult => ({
	content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});

const failure = (message: string): ToolResult => ({
	content: [{ type: "text", text: JSON.stringify({ error: message }) }],
	isError: true,
});

/** Runs a tool body and turns thrown errors into MCP errors. */
async function run(fn: () => Promise<unknown>): Promise<ToolResult> {
	try {
		return text(await fn());
	} catch (err) {
		return failure(err instanceof Error ? err.message : String(err));
	}
}

function must<T>(result: { ok: true; value: T } | { ok: false; message: string }): T {
	if (!result.ok) throw new Error(result.message);
	return result.value;
}

const mailboxArg = z.string().min(1).describe("Mailbox ID or address, e.g. user@example.com");

type Need = "read" | "draft" | "send" | "organize";

const NEED_SCOPE: Record<Need, Scope> = { read: "mail:read", draft: "mail:draft", send: "mail:send", organize: "mail:organize" };

/** A mailbox the caller may use, after checking access and (for writes) the role and scope. */
async function access(env: Env, principal: Principal, mailboxIdOrAddress: string, need: Need) {
	const registry = getRegistry(env);
	const mailbox: Mailbox | null =
		(await registry.getMailbox(mailboxIdOrAddress)) ?? (await registry.resolveAddress(mailboxIdOrAddress));
	if (!mailbox || !canUseMailbox(principal, mailbox.id)) throw new Error(`Mailbox "${mailboxIdOrAddress}" not found`);
	if (isAgent(principal) && !hasScope(principal, NEED_SCOPE[need])) {
		throw new Error(`This token doesn't have the ${NEED_SCOPE[need]} scope`);
	}
	const role = await registry.roleFor(mailbox.id, principal.email, await isAdminForMailboxes(env, principal));
	if (!role) throw new Error(`You don't have access to ${mailbox.address}`);
	if (need !== "read" && role === "viewer") throw new Error(`${mailbox.address} is read-only for you`);
	return { mailbox, stub: getMailbox(env, mailbox.id), role };
}

const addresses = (list: string[]): EmailAddress[] =>
	list.map((address) => {
		if (!isValidAddress(address)) throw new Error(`Invalid email address: ${address}`);
		return { name: "", address: normalizeAddress(address) };
	});

const iso = (ms: number) => new Date(ms).toISOString();

/** Folder names as people say them, mapped to the label IDs the mailbox uses. */
const FOLDER_IDS: Record<string, string> = {
	inbox: "INBOX",
	sent: "SENT",
	draft: "DRAFT",
	drafts: "DRAFT",
	spam: "SPAM",
	trash: "TRASH",
	bin: "TRASH",
	starred: "STARRED",
	important: "IMPORTANT",
	all: "ALL",
	snoozed: "SNOOZED",
	outbox: "OUTBOX",
	scheduled: "OUTBOX",
	muted: "MUTED",
};

async function labelIdFor(stub: ReturnType<typeof getMailbox>, label: string): Promise<string> {
	const known = FOLDER_IDS[label.trim().toLowerCase()];
	if (known) return known;
	const labels = await stub.listLabels();
	return labels.find((l) => l.id === label || l.name.toLowerCase() === label.trim().toLowerCase())?.id ?? label;
}

const people = (list: EmailAddress[]) => list.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address));

function threadSummary(t: ThreadSummary) {
	return {
		id: t.id,
		subject: t.subject,
		from: people(t.participants),
		snippet: t.snippet,
		messages: t.messageCount,
		labels: t.labelIds,
		unread: t.unread,
		hasAttachments: t.hasAttachments,
		lastMessageAt: iso(t.lastMessageAt),
		snoozedUntil: t.snoozedUntil === null ? null : iso(t.snoozedUntil),
		scheduledFor: t.scheduledFor === null ? null : iso(t.scheduledFor),
		assignedTo: t.assignedTo,
	};
}

function threadDetail(detail: ThreadDetail, includeHtml: boolean) {
	return {
		thread: threadSummary(detail.thread),
		earlierCursor: detail.earlierCursor,
		messages: detail.messages.map((m) => ({
			id: m.id,
			from: people([m.from])[0],
			to: people(m.to),
			cc: people(m.cc),
			subject: m.subject,
			date: iso(m.sentAt),
			labels: m.labelIds,
			text: m.text,
			html: includeHtml ? m.html : undefined,
			attachments: m.attachments.map((a) => ({ id: a.id, filename: a.filename, mimeType: a.mimeType, size: a.size })),
			spamSignals: m.spamSignals,
		})),
	};
}

/** Plain text to simple HTML, for tools that accept either. */
function textToHtml(value: string): string {
	const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
	return value
		.split(/\n{2,}/)
		.map((p) => `<p>${escape(p).replace(/\n/g, "<br>")}</p>`)
		.join("");
}

function buildServer(env: Env, principal: Principal): McpServer {
	const server = new McpServer({ name: "cfw-mailbox", version: APP_VERSION });

	server.registerTool(
		"list_mailboxes",
		{
			description: "List the mailboxes this user can open, with their role (owner, member or viewer).",
			inputSchema: z.object({}),
		},
		async () =>
			run(async () => {
				const mailboxes = (
					await getRegistry(env).mailboxesFor(principal.email, await isAdminForMailboxes(env, principal))
				).filter((m) => canUseMailbox(principal, m.id));
				return mailboxes.map((m) => ({ id: m.id, address: m.address, displayName: m.displayName, role: m.role }));
			}),
	);

	server.registerTool(
		"list_threads",
		{
			description: "List conversations in a folder or label, newest first. Use search_threads for anything more specific.",
			inputSchema: z.object({
				mailboxId: mailboxArg,
				label: z.string().default("INBOX").describe("INBOX, SENT, DRAFT, SPAM, TRASH, ALL, ASSIGNED, or a label name"),
				limit: z.number().int().min(1).max(50).default(20),
				cursor: z.string().optional().describe("nextCursor from the previous page"),
			}),
		},
		async ({ mailboxId, label, limit, cursor }) =>
			run(async () => {
				const { stub } = await access(env, principal, mailboxId, "read");
				const page = await stub.listThreads({ labelId: await labelIdFor(stub, label), limit, cursor, viewer: principal.email });
				return { threads: page.threads.map(threadSummary), nextCursor: page.nextCursor };
			}),
	);

	server.registerTool(
		"search_threads",
		{
			description:
				"Search with Gmail-style operators: words, \"exact phrase\", from:, to:, subject:, filename:, has:attachment, in:inbox, is:unread, after:2026/01/01, larger:1M, label:name, assigned:me.",
			inputSchema: z.object({
				mailboxId: mailboxArg,
				query: z.string().min(1).describe("Gmail-style search query"),
				limit: z.number().int().min(1).max(50).default(20),
				cursor: z.string().optional(),
				tzOffsetMinutes: z.number().int().min(-1000).max(1000).default(0),
			}),
		},
		async ({ mailboxId, query, limit, cursor, tzOffsetMinutes }) =>
			run(async () => {
				const { stub } = await access(env, principal, mailboxId, "read");
				const page = must(await stub.search({ query, limit, cursor, tzOffsetMinutes, viewer: principal.email }));
				return { threads: page.threads.map(threadSummary), nextCursor: page.nextCursor };
			}),
	);

	server.registerTool(
		"get_thread",
		{
			description:
				"Read a conversation, oldest message first. The newest 50 messages are returned; use earlierCursor with `before` for more. Set includeHtml to get the original HTML as well as text.",
			inputSchema: z.object({
				mailboxId: mailboxArg,
				threadId: z.string().min(1),
				includeHtml: z.boolean().default(false),
				before: z.string().max(200).optional().describe("earlierCursor from a previous page"),
			}),
		},
		async ({ mailboxId, threadId, includeHtml, before }) =>
			run(async () => {
				const { stub } = await access(env, principal, mailboxId, "read");
				const detail = await stub.getThread(threadId, before);
				if (!detail) throw new Error("Conversation not found");
				return threadDetail(detail, includeHtml);
			}),
	);

	server.registerTool(
		"list_labels",
		{
			description: "List the mailbox's labels with their thread and unread counts.",
			inputSchema: z.object({ mailboxId: mailboxArg }),
		},
		async ({ mailboxId }) =>
			run(async () => {
				const { stub } = await access(env, principal, mailboxId, "read");
				return stub.listLabels();
			}),
	);

	server.registerTool(
		"create_draft",
		{
			description:
				"Save a draft without sending it. Give text or html. replyToMessageId makes it a reply in that message's conversation.",
			inputSchema: z.object({
				mailboxId: mailboxArg,
				to: z.array(z.string()).max(50).default([]),
				cc: z.array(z.string()).max(50).default([]),
				bcc: z.array(z.string()).max(50).default([]),
				subject: z.string().max(998).default(""),
				text: z.string().max(300_000).optional(),
				html: z.string().max(300_000).optional(),
				replyToMessageId: z.string().optional(),
			}),
		},
		async ({ mailboxId, to, cc, bcc, subject, text: bodyText, html, replyToMessageId }) =>
			run(async () => {
				const { mailbox, stub } = await access(env, principal, mailboxId, "draft");
				if (!bodyText && !html) throw new Error("Write text or html");
				const draft = must(
					await stub.createDraft({
						mailboxId: mailbox.id,
						sender: { name: mailbox.displayName, address: mailbox.address },
						actor: principal.email,
						request: {
							to: addresses(to),
							cc: addresses(cc),
							bcc: addresses(bcc),
							subject,
							html: html ?? textToHtml(bodyText ?? ""),
							...(replyToMessageId ? { parent: { messageId: replyToMessageId, kind: "reply" as const } } : {}),
						},
					}),
				);
				return { draftId: draft.id, threadId: draft.threadId, subject: draft.subject, to: people(draft.to), saved: true };
			}),
	);

	server.registerTool(
		"update_draft",
		{
			description: "Change a saved draft. Only the fields you pass are replaced.",
			inputSchema: z.object({
				mailboxId: mailboxArg,
				draftId: z.string().min(1),
				to: z.array(z.string()).max(50).optional(),
				cc: z.array(z.string()).max(50).optional(),
				bcc: z.array(z.string()).max(50).optional(),
				subject: z.string().max(998).optional(),
				text: z.string().max(300_000).optional(),
				html: z.string().max(300_000).optional(),
			}),
		},
		async ({ mailboxId, draftId, to, cc, bcc, subject, text: bodyText, html }) =>
			run(async () => {
				const { stub } = await access(env, principal, mailboxId, "draft");
				const current = await stub.getDraft(draftId);
				if (!current) throw new Error("Draft not found");
				const draft = must(
					await stub.updateDraft(draftId, {
						to: to ? addresses(to) : current.to,
						cc: cc ? addresses(cc) : current.cc,
						bcc: bcc ? addresses(bcc) : current.bcc,
						subject: subject ?? current.subject,
						html: html ?? (bodyText !== undefined ? textToHtml(bodyText) : current.html),
					}),
				);
				return { draftId: draft.id, subject: draft.subject, to: people(draft.to), saved: true };
			}),
	);

	server.registerTool(
		"send_draft",
		{
			description: "Send a saved draft. With `at` (ISO 8601), schedule it instead of sending now.",
			inputSchema: z.object({
				mailboxId: mailboxArg,
				draftId: z.string().min(1),
				at: z.string().datetime({ offset: true }).optional().describe("ISO 8601 time to schedule the send"),
				idempotencyKey: z
					.string()
					.min(1)
					.max(200)
					.optional()
					.describe("Retry with the same key to get the first result instead of sending twice"),
			}),
		},
		async ({ mailboxId, draftId, at, idempotencyKey }) =>
			run(async () => {
				const { stub } = await access(env, principal, mailboxId, "send");
				const outcome = await runIdempotent(stub, parseIdempotencyKey(idempotencyKey), `send:${draftId}`, async () => {
					const result = must(
						await sendDraftAs({
							env,
							principal,
							mailboxId,
							stub,
							draftId,
							at: at ? Date.parse(at) : undefined,
						}),
					);
					return { value: result, status: 200 };
				});
				const result = outcome.value;
				// Held for approval: return the 202 shape, not a send result.
				if ("approvalId" in result) return result;
				return { status: result.status, draftId: result.draftId, threadId: result.threadId, sendAt: iso(result.sendAt) };
			}),
	);

	server.registerTool(
		"send_email",
		{
			description: "Create and send a message in one step. With `at`, schedule it instead of sending now.",
			inputSchema: z.object({
				mailboxId: mailboxArg,
				to: z.array(z.string()).min(1).max(50),
				cc: z.array(z.string()).max(50).default([]),
				bcc: z.array(z.string()).max(50).default([]),
				subject: z.string().max(998).default(""),
				text: z.string().max(300_000).optional(),
				html: z.string().max(300_000).optional(),
				replyToMessageId: z.string().optional(),
				at: z.string().datetime({ offset: true }).optional(),
				idempotencyKey: z
					.string()
					.min(1)
					.max(200)
					.optional()
					.describe("Retry with the same key to get the first result instead of sending twice"),
			}),
		},
		async ({ mailboxId, to, cc, bcc, subject, text: bodyText, html, replyToMessageId, at, idempotencyKey }) =>
			run(async () => {
				const { mailbox, stub } = await access(env, principal, mailboxId, "draft");
				if (isAgent(principal) && !hasScope(principal, "mail:send")) throw new Error("This token doesn't have the mail:send scope");
				if (!bodyText && !html) throw new Error("Write text or html");
				const outcome = await runIdempotent(
					stub,
					parseIdempotencyKey(idempotencyKey),
					`send_email:${mailbox.id}`,
					async () => {
						const draft = must(
							await stub.createDraft({
								mailboxId: mailbox.id,
								sender: { name: mailbox.displayName, address: mailbox.address },
						actor: principal.email,
								request: {
									to: addresses(to),
									cc: addresses(cc),
									bcc: addresses(bcc),
									subject,
									html: html ?? textToHtml(bodyText ?? ""),
									...(replyToMessageId ? { parent: { messageId: replyToMessageId, kind: "reply" as const } } : {}),
								},
							}),
						);
						const result = must(
							await sendDraftAs({ env, principal, mailboxId, stub, draftId: draft.id, at: at ? Date.parse(at) : undefined }),
						);
						const value =
							"approvalId" in result
								? result
								: { status: result.status, draftId: draft.id, threadId: result.threadId, sendAt: iso(result.sendAt) };
						return { value, status: 200 };
					},
				);
				return outcome.value;
			}),
	);

	server.registerTool(
		"modify_thread",
		{
			description:
				"Add or remove labels on a conversation: archive (remove INBOX), trash (add TRASH), spam (add SPAM), read (remove UNREAD), star (add STARRED), mute (add MUTED and remove INBOX), or a label ID.",
			inputSchema: z.object({
				mailboxId: mailboxArg,
				threadId: z.string().min(1),
				addLabels: z.array(z.string()).max(20).default([]),
				removeLabels: z.array(z.string()).max(20).default([]),
			}),
		},
		async ({ mailboxId, threadId, addLabels, removeLabels }) =>
			run(async () => {
				const { stub } = await access(env, principal, mailboxId, "organize");
				const result = must(await stub.modifyThreads([threadId], addLabels, removeLabels));
				return { changes: result.changes.length, labels: addLabels, removed: removeLabels };
			}),
	);

	server.registerTool(
		"list_blocked_senders",
		{
			description: "List the addresses and domains this mailbox blocks.",
			inputSchema: z.object({ mailboxId: mailboxArg }),
		},
		async ({ mailboxId }) =>
			run(async () => {
				const { stub } = await access(env, principal, mailboxId, "read");
				return stub.listBlockedSenders();
			}),
	);

	server.registerTool(
		"block_sender",
		{
			description: "Block an address (person@example.com) or a whole domain (example.com). Their mail goes to Spam.",
			inputSchema: z.object({
				mailboxId: mailboxArg,
				value: z.string().min(1).describe("person@example.com or example.com"),
			}),
		},
		async ({ mailboxId, value }) =>
			run(async () => {
				const { stub } = await access(env, principal, mailboxId, "organize");
				return must(await stub.blockSender(value));
			}),
	);

	server.registerTool(
		"unblock_sender",
		{
			description: "Remove an entry from the blocked senders list (use list_blocked_senders for its id).",
			inputSchema: z.object({ mailboxId: mailboxArg, blockedId: z.string().min(1) }),
		},
		async ({ mailboxId, blockedId }) =>
			run(async () => {
				const { stub } = await access(env, principal, mailboxId, "organize");
				must(await stub.unblockSender(blockedId));
				return { unblocked: true };
			}),
	);

	server.registerTool(
		"list_pending_sends",
		{
			description: "Sends held for a person's approval, newest first. Approving happens in the web app, not here.",
			inputSchema: z.object({
				mailboxId: mailboxArg,
				limit: z.number().int().min(1).max(100).default(20),
			}),
		},
		async ({ mailboxId, limit }) =>
			run(async () => {
				const { stub } = await access(env, principal, mailboxId, "read");
				const approvals = await stub.listApprovals({ status: "pending", limit });
				return approvals.map((a) => ({
					id: a.id,
					draftId: a.draftId,
					to: people(a.to),
					cc: people(a.cc),
					bcc: people(a.bcc),
					subject: a.subject,
					snippet: a.snippet,
					attachments: a.attachmentCount,
					requestedBy: a.requestedByToken ?? a.requestedBy,
					createdAt: iso(a.createdAt),
				}));
			}),
	);

	server.registerTool(
		"get_pending_send",
		{
			description: "One held send with the draft's body, for a person to review in the web app.",
			inputSchema: z.object({ mailboxId: mailboxArg, approvalId: z.string().min(1) }),
		},
		async ({ mailboxId, approvalId }) =>
			run(async () => {
				const { stub } = await access(env, principal, mailboxId, "read");
				const approval = await stub.getApproval(approvalId);
				if (!approval) throw new Error("Pending send not found");
				return {
					id: approval.id,
					draftId: approval.draftId,
					status: approval.status,
					to: people(approval.to),
					cc: people(approval.cc),
					bcc: people(approval.bcc),
					subject: approval.subject,
					html: approval.html,
					attachments: approval.attachments.map((a) => ({ id: a.id, filename: a.filename, mimeType: a.mimeType, size: a.size })),
					requestedBy: approval.requestedByToken ?? approval.requestedBy,
					createdAt: iso(approval.createdAt),
				};
			}),
	);

	return server;
}

export async function handleMcp(request: Request, env: Env): Promise<Response> {
	let principal: Principal;
	try {
		principal = await authenticateRequest(request, env);
		await rateLimit(env.API_LIMITER, principal.email);
	} catch (err) {
		if (err instanceof HttpError) return new Response(JSON.stringify({ error: err.message }), { status: err.status, headers: { "Content-Type": "application/json" } });
		throw err;
	}

	const handler = createMcpHandler(() => buildServer(env, principal));
	return handler.fetch(request);
}
