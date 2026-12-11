import { Hono, type Context } from "hono";
import { canUseMailbox, isAdminForMailboxes } from "../auth/principal";
import { HttpError } from "../lib/http";
import { getMailbox, type OutboxEventRow } from "../mailbox/MailboxDO";
import { getRegistry } from "../registry/RegistryDO";
import type { AppEnv } from "./common";

/**
 * `GET /api/events` — a Server-Sent Events stream of the same events webhooks
 * receive. It reads each mailbox's `outbox_events` table (so a reconnect can
 * replay up to 24 hours), merging them into one stream.
 *
 * SSE is a long request, so the stream ends itself after a few minutes and the
 * client reconnects with `Last-Event-ID`; a comment every 25 seconds keeps
 * proxies from timing it out. Reconnect cursors are per mailbox and are encoded
 * in each event's `id:`, because outbox IDs are only unique inside one mailbox.
 */

/** A request may watch this many mailboxes; more would need one DO poll each. */
const MAX_MAILBOXES = 20;
const POLL_MS = 2_000;
const HEARTBEAT_MS = 25_000;
const ACCESS_RECHECK_MS = 30_000;
/** Clients reconnect after this; it keeps a single request from living forever. */
const LIFETIME_MS = 4 * 60_000;
/** Events per stream before closing and letting the client reconnect. */
const MAX_EVENTS = 2_000;
/** Open streams one identity may hold; each costs Durable Object polls. */
const MAX_STREAMS_PER_IDENTITY = 3;
/** A lease a little longer than the stream, in case it ends without releasing. */
const STREAM_LEASE_MS = LIFETIME_MS + 60_000;
/** Rows requested from one mailbox per poll. */
const BATCH = 200;
/** Stop writing if the client has stopped reading and this much is buffered. */
const MAX_BUFFERED_BYTES = -512_000;

const MAILBOX_ID = /^[A-Za-z0-9_-]{1,100}$/;

interface FreshEvent {
	mailboxId: string;
	row: OutboxEventRow;
}

const encoder = new TextEncoder();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `mailboxId:outboxId[,mailboxId:outboxId…]`, the only thing in `id:`. */
function parseCursors(value: string | undefined): Map<string, number> {
	const cursors = new Map<string, number>();
	for (const part of (value ?? "").split(",")) {
		const at = part.lastIndexOf(":");
		if (at <= 0) continue;
		const mailboxId = part.slice(0, at);
		const id = Number(part.slice(at + 1));
		if (MAILBOX_ID.test(mailboxId) && Number.isFinite(id) && id >= 0) cursors.set(mailboxId, Math.trunc(id));
	}
	return cursors;
}

function cursorHeader(cursors: Map<string, number>, watched: readonly string[]): string {
	return watched.map((id) => `${id}:${cursors.get(id) ?? 0}`).join(",");
}

/** Mailboxes this principal may watch, or a 403 when it asked for one it can't read. */
async function watchedMailboxes(c: Context<AppEnv>): Promise<string[]> {
	const identity = c.get("identity");
	const requested = c.req.queries("mailbox") ?? [];
	const registry = getRegistry(c.env);
	const isAdmin = await isAdminForMailboxes(c.env, identity);

	if (requested.length > MAX_MAILBOXES) throw new HttpError(400, `At most ${MAX_MAILBOXES} mailboxes per stream`);

	if (requested.length) {
		const unique = [...new Set(requested)];
		for (const id of unique) {
			if (!MAILBOX_ID.test(id)) throw new HttpError(400, "Invalid mailbox ID");
			// A token restricted to other mailboxes, or a person with no role, gets 403 here.
			const allowed = canUseMailbox(identity, id) && !!(await registry.roleFor(id, identity.email, isAdmin));
			if (!allowed) throw new HttpError(403, "You can't read that mailbox");
		}
		return unique;
	}

	const all = (await registry.mailboxesFor(identity.email, isAdmin)).filter((mailbox) => canUseMailbox(identity, mailbox.id));
	return all.slice(0, MAX_MAILBOXES).map((mailbox) => mailbox.id);
}

export const eventRoutes = new Hono<AppEnv>();

eventRoutes.get("/", async (c) => {
	const requestedSince = c.req.query("since");
	const since = requestedSince === undefined || requestedSince === "" ? 0 : Number(requestedSince);
	if (!Number.isFinite(since) || since < 0 || since > Number.MAX_SAFE_INTEGER) {
		throw new HttpError(400, "since must be a whole number");
	}
	const lastEventId = c.req.header("last-event-id");
	if (lastEventId && lastEventId.length > 4096) throw new HttpError(400, "Last-Event-ID is too long");

	const watched = await watchedMailboxes(c);
	const identity = c.get("identity");
	const isAdmin = await isAdminForMailboxes(c.env, identity);
	const registry = getRegistry(c.env);
	const leaseId = crypto.randomUUID();
	// One long request polls every watched mailbox for minutes; bound how many
	// such requests one identity can hold at once.
	if (!(await registry.acquireEventStream(identity.email, leaseId, STREAM_LEASE_MS, MAX_STREAMS_PER_IDENTITY))) {
		throw new HttpError(429, "Too many live event streams. Close another tab and try again.");
	}
	const cursors = parseCursors(lastEventId);
	// Every watched mailbox starts at its own cursor, or at `since`.
	for (const id of watched) if (!cursors.has(id)) cursors.set(id, Math.trunc(since));

	let closed = false;
	let released = false;
	const release = async () => {
		if (released) return;
		released = true;
		await registry.releaseEventStream(leaseId).catch(() => {});
	};
	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			const write = (text: string): boolean => {
				if (closed) return false;
				try {
					controller.enqueue(encoder.encode(text));
					return true;
				} catch {
					closed = true;
					return false;
				}
			};

			try {
				// Tells EventSource-style clients how soon to come back after the bounded lifetime.
				write("retry: 3000\n\n");
				const startedAt = Date.now();
				let lastCheck = startedAt;
				let lastHeartbeat = startedAt;
				let written = 0;
				const seen = new Set<string>();

				while (!closed && Date.now() - startedAt < LIFETIME_MS) {
					if (Date.now() - lastCheck >= ACCESS_RECHECK_MS) {
						lastCheck = Date.now();
						for (const id of watched) {
							if (!canUseMailbox(identity, id) || !(await getRegistry(c.env).roleFor(id, identity.email, isAdmin))) {
								write(`event: error\ndata: ${JSON.stringify({ error: "Access to this mailbox was withdrawn" })}\n\n`);
								closed = true;
								break;
							}
						}
						if (closed) break;
					}

					const batches = await Promise.all(
						watched.map(async (mailboxId) => {
							try {
								const result = await getMailbox(c.env, mailboxId).eventsSince(cursors.get(mailboxId) ?? 0, BATCH);
								return { mailboxId, events: result.events };
							} catch {
								// A deleted mailbox is caught by the access check; skip this poll.
								return { mailboxId, events: [] as OutboxEventRow[] };
							}
						}),
					);

					const fresh: FreshEvent[] = [];
					for (const batch of batches) {
						for (const row of batch.events) {
							if (!seen.has(row.eventId)) fresh.push({ mailboxId: batch.mailboxId, row });
						}
					}
					fresh.sort((a, b) => a.row.createdAt - b.row.createdAt || a.row.id - b.row.id);
					if (fresh.length > MAX_EVENTS - written) fresh.length = MAX_EVENTS - written;

					for (const { mailboxId, row } of fresh) {
						// Advance that mailbox only as its events go out, so a reconnect can't skip one.
						cursors.set(mailboxId, row.id);
						seen.add(row.eventId);
						written++;
						if (!write(`id: ${cursorHeader(cursors, watched)}\nevent: ${row.type}\ndata: ${row.payload}\n\n`)) {
							written--;
							break;
						}
					}

					if (written >= MAX_EVENTS) break;
					if (controller.desiredSize !== null && controller.desiredSize < MAX_BUFFERED_BYTES) break;

					if (Date.now() - lastHeartbeat >= HEARTBEAT_MS) {
						lastHeartbeat = Date.now();
						write(": keep-alive\n\n");
					}
					await sleep(POLL_MS);
				}
			} finally {
				if (!closed) {
					closed = true;
					try {
						controller.close();
					} catch {
						// Already closed by the client.
					}
				}
				await release();
			}
		},
		cancel() {
			closed = true;
			return release();
		},
	});

	// The stream is unbounded by design; the client reconnects when it ends.
	return new Response(stream, {
		headers: {
			"Content-Type": "text/event-stream; charset=utf-8",
			"Cache-Control": "no-store, no-transform",
			Connection: "keep-alive",
			"X-Accel-Buffering": "no",
		},
	});
});
