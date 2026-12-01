import { Hono } from "hono";
import { z } from "zod";
import { normalizeAddress } from "../../shared/address";
import {
	FOLLOW_UP_LIMITS,
	type FollowUp,
	type FollowUpsSettings,
	type FollowUpsSettingsUpdate,
	type FollowUpStatus,
} from "../../shared/extensions";
import { type AppEnv, parseBody } from "../../workers/api/common";
import { HttpError } from "../../workers/lib/http";
import { getMailbox } from "../../workers/mailbox/MailboxDO";
import { getRegistry } from "../../workers/registry/RegistryDO";
import { requireMailboxRole } from "../mailbox";

const RecordBody = z.object({
	id: z.string().min(1).max(64),
	mailboxId: z.string().min(1).max(64),
	threadId: z.string().min(1).max(64),
	draftId: z.string().min(1).max(64),
	dueAt: z.number().int(),
	createdAt: z.number().int().nonnegative(),
});

const SettingsBody = z.object({
	enabled: z.boolean().optional(),
	followUps: z.array(RecordBody).max(FOLLOW_UP_LIMITS.followUps, `You can keep ${FOLLOW_UP_LIMITS.followUps} follow-ups`).optional(),
});

const CreateBody = z.object({
	mailboxId: z.string().min(1).max(64),
	threadId: z.string().min(1).max(64),
	draftId: z.string().min(1).max(64),
	dueAt: z.number().int(),
});

const DueBody = z.object({ dueAt: z.number().int() });

const DAY_MS = 24 * 60 * 60 * 1000;

function checkDue(dueAt: number) {
	if (dueAt > Date.now() + FOLLOW_UP_LIMITS.days * DAY_MS) throw new HttpError(400, "That reminder is too far ahead.");
}

interface StoredSettings {
	followUps: FollowUp[];
}

/** Each user's own reminders. They apply in every mailbox; turning the extension off keeps them. */
export async function getFollowUpsSettings(env: Env, email: string): Promise<FollowUpsSettings> {
	const row = await getRegistry(env).getUserExtension(email, "followups");
	if (!row) return { enabled: false, followUps: [] };
	let stored: Partial<StoredSettings> = {};
	try {
		stored = JSON.parse(row.settings) as Partial<StoredSettings>;
	} catch {
		// A row from an older version, or a corrupted one: start clean.
	}
	return { enabled: row.enabled, followUps: stored.followUps ?? [] };
}

async function save(env: Env, email: string, enabled: boolean, followUps: FollowUp[]): Promise<FollowUpsSettings> {
	if (followUps.length > FOLLOW_UP_LIMITS.followUps) throw new HttpError(413, `You can keep ${FOLLOW_UP_LIMITS.followUps} follow-ups at a time.`);
	await getRegistry(env).saveUserExtension(email, "followups", { enabled, settings: JSON.stringify({ followUps } satisfies StoredSettings), secret: null });
	return { enabled, followUps };
}

export const followUpsRoutes = new Hono<AppEnv>();

followUpsRoutes.get("/", async (c) => c.json<FollowUpsSettings>(await getFollowUpsSettings(c.env, c.get("identity").email)));

/** The current mailbox's reminders, with whether each one has been answered. */
followUpsRoutes.get("/status", async (c) => {
	const mailboxId = c.req.query("mailboxId") ?? "";
	if (!mailboxId) throw new HttpError(400, "A mailboxId is required");
	await requireMailboxRole(c, mailboxId);
	const settings = await getFollowUpsSettings(c.env, c.get("identity").email);
	const entry = await getRegistry(c.env).getMailbox(mailboxId);
	if (!entry) throw new HttpError(404, "Mailbox not found");
	const me = normalizeAddress(entry.address);
	const mailbox = getMailbox(c.env, mailboxId);

	const rows = await Promise.all(
		settings.followUps
			.filter((f) => f.mailboxId === mailboxId)
			.map(async (f): Promise<FollowUpStatus> => {
				const thread = await mailbox.getThread(f.threadId);
				if (!thread) return { ...f, subject: null, replied: false };
				const replied = thread.messages.some((m) => normalizeAddress(m.from.address) !== me && m.receivedAt >= f.createdAt);
				return { ...f, subject: thread.thread.subject, replied };
			}),
	);
	return c.json<FollowUpStatus[]>(rows);
});

followUpsRoutes.put("/", async (c) => {
	const update = await parseBody(c.req.raw, SettingsBody);
	const current = await getFollowUpsSettings(c.env, c.get("identity").email);
	return c.json<FollowUpsSettings>(await save(c.env, c.get("identity").email, update.enabled ?? current.enabled, update.followUps ?? current.followUps));
});

followUpsRoutes.post("/", async (c) => {
	const body = await parseBody(c.req.raw, CreateBody);
	checkDue(body.dueAt);
	await requireMailboxRole(c, body.mailboxId);
	const thread = await getMailbox(c.env, body.mailboxId).getThread(body.threadId);
	if (!thread) throw new HttpError(404, "Thread not found");
	const settings = await getFollowUpsSettings(c.env, c.get("identity").email);
	if (settings.followUps.length >= FOLLOW_UP_LIMITS.followUps) throw new HttpError(409, "You have as many follow-ups as you can keep. Mark some done.");
	const followUp: FollowUp = { id: crypto.randomUUID(), ...body, createdAt: Date.now() };
	await save(c.env, c.get("identity").email, settings.enabled, [...settings.followUps, followUp]);
	return c.json(followUp, 201);
});

followUpsRoutes.patch("/:id", async (c) => {
	const { dueAt } = await parseBody(c.req.raw, DueBody);
	checkDue(dueAt);
	const settings = await getFollowUpsSettings(c.env, c.get("identity").email);
	if (!settings.followUps.some((f) => f.id === c.req.param("id"))) throw new HttpError(404, "No such follow-up");
	const followUps = settings.followUps.map((f) => (f.id === c.req.param("id") ? { ...f, dueAt } : f));
	return c.json<FollowUpsSettings>(await save(c.env, c.get("identity").email, settings.enabled, followUps));
});

followUpsRoutes.delete("/:id", async (c) => {
	const settings = await getFollowUpsSettings(c.env, c.get("identity").email);
	const followUps = settings.followUps.filter((f) => f.id !== c.req.param("id"));
	if (followUps.length === settings.followUps.length) throw new HttpError(404, "No such follow-up");
	return c.json<FollowUpsSettings>(await save(c.env, c.get("identity").email, settings.enabled, followUps));
});

/** Undoing a send takes its reminder with it. */
followUpsRoutes.delete("/draft/:draftId", async (c) => {
	const settings = await getFollowUpsSettings(c.env, c.get("identity").email);
	const followUps = settings.followUps.filter((f) => f.draftId !== c.req.param("draftId"));
	await save(c.env, c.get("identity").email, settings.enabled, followUps);
	return c.json<FollowUpsSettings>({ enabled: settings.enabled, followUps });
});
