import type { EmailAddress, PushPayload, PushPreferenceKey } from "../../shared/api";
import { normalizeAddress } from "../../shared/address";
import { adminEmails } from "../auth/access";
import { getRegistry } from "../registry/RegistryDO";
import { encryptPayload, MAX_PUSH_PLAINTEXT, type PushSubscriptionKeys, vapidAuthorization, type VapidKeys } from "./webpush";

/** How the Worker reaches push services. Tests replace `send`. */
export const pushTransport = {
	send: (url: string, init: RequestInit): Promise<Response> => fetch(url, init),
};

export type PushOutcome = "sent" | "gone" | "failed";

/** Encrypts and delivers one notification to one browser. */
export async function sendPush(
	sub: PushSubscriptionKeys,
	payload: PushPayload,
	vapid: VapidKeys,
	subject: string,
	options: { topic?: string; ttlSeconds?: number } = {},
): Promise<PushOutcome> {
	const body = await encryptPayload(sub, fitPayload(payload));
	const headers: Record<string, string> = {
		Authorization: await vapidAuthorization(sub.endpoint, vapid, subject),
		"Content-Encoding": "aes128gcm",
		"Content-Type": "application/octet-stream",
		TTL: String(options.ttlSeconds ?? 24 * 3600),
		Urgency: "normal",
	};
	// A newer notification for the same conversation replaces one still waiting at the push service.
	if (options.topic) headers.Topic = options.topic.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
	try {
		const res = await pushTransport.send(sub.endpoint, { method: "POST", headers, body });
		// 404 and 410: the browser unsubscribed or the subscription expired.
		if (res.status === 404 || res.status === 410) return "gone";
		if (!res.ok) {
			console.warn("Push failed", { host: new URL(sub.endpoint).host, status: res.status });
			return "failed";
		}
		return "sent";
	} catch (err) {
		console.warn("Push failed", { host: new URL(sub.endpoint).host, err: String(err) });
		return "failed";
	}
}

/** Shortens the text until the JSON fits in one push message. */
function fitPayload(payload: PushPayload): Uint8Array<ArrayBuffer> {
	const enc = new TextEncoder();
	let p = payload;
	for (;;) {
		const bytes = enc.encode(JSON.stringify(p));
		if (bytes.length <= MAX_PUSH_PLAINTEXT || (!p.body && p.title.length <= 100)) return bytes;
		p = p.body ? { ...p, body: p.body.slice(0, Math.floor(p.body.length / 2)) } : { ...p, title: p.title.slice(0, 100) };
	}
}

/** Encrypts a payload for every browser that subscribed to this mailbox. */
async function notifyMailbox(
	env: Env,
	mailbox: { id: string; address: string },
	payload: PushPayload,
	options: { topic?: string; ttlSeconds?: number; exclude?: string[] } = {},
	/** When set, only these people's browsers are told. */
	only?: string[],
	/** The browser's per-event switch this notification obeys. */
	preference?: PushPreferenceKey,
): Promise<void> {
	const registry = getRegistry(env);
	let targets = await registry.pushTargets(mailbox.id, [...adminEmails(env)]);
	const excluded = new Set((options.exclude ?? []).map((address) => normalizeAddress(address)));
	if (excluded.size) targets = targets.filter((target) => !excluded.has(normalizeAddress(target.userEmail)));
	if (only) {
		const wanted = new Set(only.map((address) => normalizeAddress(address)));
		targets = targets.filter((target) => wanted.has(normalizeAddress(target.userEmail)));
	}
	if (preference) targets = targets.filter((target) => target.preferences[preference]);
	if (!targets.length) return;
	const vapid = await registry.vapidKeys();
	const outcomes = await Promise.all(
		targets.map((target) => sendPush(target, payload, vapid, `mailto:${mailbox.address}`, options)),
	);
	await Promise.all(targets.map((target, i) => (outcomes[i] === "gone" ? registry.removePushSubscription(target.endpoint) : null)));
}

/**
 * Tells every browser subscribed to this mailbox that a message arrived. Never throws: a
 * notification that can't be sent must not fail delivery.
 */
export async function notifyNewMail(
	env: Env,
	mailbox: { id: string; address: string },
	message: { threadId: string; from: EmailAddress; subject: string; snippet: string; exclude?: string[] },
): Promise<void> {
	try {
		await notifyMailbox(
			env,
			mailbox,
			{
				type: "mail",
				mailboxId: mailbox.id,
				mailboxAddress: mailbox.address,
				threadId: message.threadId,
				title: message.from.name || message.from.address || "New message",
				body: [message.subject || "(no subject)", message.snippet].filter(Boolean).join("\n"),
			},
			{ topic: message.threadId.replace(/-/g, ""), exclude: message.exclude },
			undefined,
			"newMail",
		);
	} catch (err) {
		console.warn("New-mail notification failed", String(err));
	}
}

/**
 * Tells the mailbox's browsers that snoozed conversations came back. One
 * conversation opens itself; several produce one summary notification.
 */
export async function notifySnoozed(
	env: Env,
	mailbox: { id: string; address: string },
	threads: { id: string; subject: string }[],
): Promise<void> {
	if (!threads.length) return;
	try {
		const one = threads.length === 1 ? threads[0]! : null;
		const payload: PushPayload = {
			type: "snooze",
			mailboxId: mailbox.id,
			mailboxAddress: mailbox.address,
			threadId: one?.id ?? null,
			title: one ? one.subject || "(no subject)" : `${threads.length} snoozed conversations are back`,
			body: one
				? "This conversation is back in your Inbox."
				: threads
						.slice(0, 3)
						.map((thread) => thread.subject || "(no subject)")
						.join("\n"),
		};
		await notifyMailbox(env, mailbox, payload, { topic: one ? one.id.replace(/-/g, "") : `snooze-${mailbox.id}` }, undefined, "snooze");
	} catch (err) {
		console.warn("Snooze notification failed", String(err));
	}
}

/** Tells the mailbox's browsers that an agent's send is waiting for a person. */
export async function notifyApproval(
	env: Env,
	mailbox: { id: string; address: string },
	approval: { id: string; threadId: string | null; subject: string; to: EmailAddress[] },
): Promise<void> {
	try {
		const recipients = approval.to.map((address) => address.address).join(", ");
		await notifyMailbox(
			env,
			mailbox,
			{
				type: "approval",
				mailboxId: mailbox.id,
				mailboxAddress: mailbox.address,
				approvalId: approval.id,
				threadId: approval.threadId,
				title: "Approval needed",
				body: [approval.subject || "(no subject)", recipients ? `To: ${recipients}` : ""].filter(Boolean).join("\n"),
			},
			{ topic: `approval-${approval.id}` },
			undefined,
			"approval",
		);
	} catch (err) {
		console.warn("Approval notification failed", String(err));
	}
}

/** "sofia@example.com" → "sofia"; enough to name a teammate in a notification. */
const shortAddress = (address: string) => address.split("@")[0] || address;

/** Tells the new assignee's browsers that a conversation now belongs to them. */
export async function notifyAssignment(
	env: Env,
	mailbox: { id: string; address: string },
	info: { threadId: string; subject: string; by: string; automatic?: boolean },
	assignee: string,
): Promise<void> {
	try {
		await notifyMailbox(
			env,
			mailbox,
			{
				type: "assignment",
				mailboxId: mailbox.id,
				mailboxAddress: mailbox.address,
				threadId: info.threadId,
				title: info.subject || "(no subject)",
				body: info.automatic ? "A filter assigned this conversation to you." : `${shortAddress(info.by)} assigned this conversation to you.`,
			},
			{ topic: `assign-${info.threadId}` },
			[assignee],
			"assignment",
		);
	} catch (err) {
		console.warn("Assignment notification failed", String(err));
	}
}

/** Tells the people named in a note, and nobody else, that it was left for them. */
export async function notifyMention(
	env: Env,
	mailbox: { id: string; address: string },
	info: { threadId: string; subject: string; by: string; note: string },
	mentions: string[],
): Promise<void> {
	if (!mentions.length) return;
	try {
		const preview = info.note.replace(/\s+/g, " ").trim().slice(0, 140);
		await notifyMailbox(
			env,
			mailbox,
			{
				type: "mention",
				mailboxId: mailbox.id,
				mailboxAddress: mailbox.address,
				threadId: info.threadId,
				title: `${shortAddress(info.by)} mentioned you`,
				body: [info.subject || "(no subject)", preview].filter(Boolean).join("\n"),
			},
			{ topic: `mention-${info.threadId}` },
			mentions,
			"mention",
		);
	} catch (err) {
		console.warn("Mention notification failed", String(err));
	}
}
