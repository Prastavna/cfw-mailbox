import { Hono } from "hono";
import { z } from "zod";
import { UNSUBSCRIBE_LIMITS, type UnsubscribeInfo, type UnsubscribeSettings, type UnsubscribedSender } from "../../shared/extensions";
import { type AppEnv, parseBody, rateLimit } from "../../workers/api/common";
import { HttpError } from "../../workers/lib/http";
import { getMailbox } from "../../workers/mailbox/MailboxDO";
import { getRegistry } from "../../workers/registry/RegistryDO";
import { requireMailboxRole } from "../mailbox";
import { isPublicHttpsUrl, parseUnsubscribeHeaders } from "./headers";

const InfoQuery = z.object({ mailboxId: z.string().min(1).max(64), threadId: z.string().min(1).max(64) });
const OneClickBody = z.object({ mailboxId: z.string().min(1).max(64), messageId: z.string().min(1).max(128) });
const SettingsBody = z.object({ enabled: z.boolean().optional() });

interface StoredSettings {
	history: UnsubscribedSender[];
}

/** Each user's own Unsubscribe settings and the senders they've unsubscribed from. */
export async function getUnsubscribeSettings(env: Env, email: string): Promise<UnsubscribeSettings> {
	const row = await getRegistry(env).getUserExtension(email, "unsubscribe");
	if (!row) return { enabled: false, history: [] };
	let stored: Partial<StoredSettings> = {};
	try {
		stored = JSON.parse(row.settings) as Partial<StoredSettings>;
	} catch {
		// A row from an older version, or a corrupted one: start clean.
	}
	return { enabled: row.enabled, history: stored.history ?? [] };
}

async function save(env: Env, email: string, enabled: boolean, history: UnsubscribedSender[]): Promise<UnsubscribeSettings> {
	await getRegistry(env).saveUserExtension(email, "unsubscribe", {
		enabled,
		settings: JSON.stringify({ history: history.slice(0, UNSUBSCRIBE_LIMITS.history) } satisfies StoredSettings),
		secret: null,
	});
	return { enabled, history };
}

/** The top of the raw message: headers only, ranged so a 25 MB message isn't read. */
async function rawHeaders(env: Env, mailboxId: string, messageId: string): Promise<string> {
	const key = await getMailbox(env, mailboxId).getRawKey(messageId);
	if (!key) return "";
	const object = await env.BUCKET.get(key, { range: { offset: 0, length: UNSUBSCRIBE_LIMITS.headerBytes } });
	return object ? await object.text() : "";
}

export const unsubscribeRoutes = new Hono<AppEnv>();

unsubscribeRoutes.get("/", async (c) => c.json<UnsubscribeSettings>(await getUnsubscribeSettings(c.env, c.get("identity").email)));

unsubscribeRoutes.put("/", async (c) => {
	const update = await parseBody(c.req.raw, SettingsBody);
	const current = await getUnsubscribeSettings(c.env, c.get("identity").email);
	return c.json<UnsubscribeSettings>(await save(c.env, c.get("identity").email, update.enabled ?? current.enabled, current.history));
});

/** What a conversation's newest received message offers: a one-click target, a page, or an address. */
unsubscribeRoutes.get("/info", async (c) => {
	const query = InfoQuery.safeParse(c.req.query());
	if (!query.success) throw new HttpError(400, "A mailboxId and threadId are required");
	await requireMailboxRole(c, query.data.mailboxId);
	await rateLimit(c.env.API_LIMITER, c.get("identity").email);

	const thread = await getMailbox(c.env, query.data.mailboxId).getThread(query.data.threadId);
	if (!thread) throw new HttpError(404, "Thread not found");
	const message = [...thread.messages].reverse().find((m) => m.hasRaw);
	if (!message) throw new HttpError(404, "There's no received message here to check.");

	const headers = parseUnsubscribeHeaders(await rawHeaders(c.env, query.data.mailboxId, message.id));
	const url = headers.https && isPublicHttpsUrl(headers.https) ? headers.https : null;
	return c.json<UnsubscribeInfo>({
		messageId: message.id,
		sender: message.from,
		listId: headers.listId,
		url,
		oneClick: headers.oneClick && url !== null,
		mailto: headers.mailto,
	});
});

/** RFC 8058: POST "List-Unsubscribe=One-Click" to the message's own link, never a client's. */
unsubscribeRoutes.post("/one-click", async (c) => {
	const body = await parseBody(c.req.raw, OneClickBody);
	const email = c.get("identity").email;
	// One-click POSTs to the sender, so it is a state change: viewers are read-only.
	await requireMailboxRole(c, body.mailboxId, "member");
	await rateLimit(c.env.HEAVY_LIMITER, email);

	const settings = await getUnsubscribeSettings(c.env, email);
	if (!settings.enabled) throw new HttpError(403, "Unsubscribe is off.");

	const mailbox = getMailbox(c.env, body.mailboxId);
	const threadId = await mailbox.threadIdOf(body.messageId);
	const thread = threadId ? await mailbox.getThread(threadId) : null;
	const message = thread?.messages.find((m) => m.id === body.messageId);
	if (!message) throw new HttpError(404, "Message not found");

	const headers = parseUnsubscribeHeaders(await rawHeaders(c.env, body.mailboxId, message.id));
	if (!headers.https || !headers.oneClick) throw new HttpError(400, "This sender doesn't offer one-click unsubscribe.");
	if (!isPublicHttpsUrl(headers.https)) throw new HttpError(400, "The unsubscribe link in this message can't be used.");

	let response: Response;
	try {
		response = await fetch(headers.https, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: "List-Unsubscribe=One-Click",
			redirect: "manual",
			signal: AbortSignal.timeout(UNSUBSCRIBE_LIMITS.timeoutMs),
		});
	} catch {
		throw new HttpError(502, "Couldn't reach the sender's unsubscribe page.");
	}
	if (response.status >= 400) throw new HttpError(502, `The sender's unsubscribe page refused the request (${response.status}).`);

	const record: UnsubscribedSender = { id: crypto.randomUUID(), address: message.from.address, name: message.from.name, at: Date.now() };
	await save(c.env, email, settings.enabled, [record, ...settings.history]);
	return c.json({ ok: true });
});
