import {
	ADDRESS_BOOK_LIMITS,
	ALL_MAIL,
	ASSIGNED_MAIL,
	type ApprovalDetail,
	type ApprovalStatus,
	type ApprovalSummary,
	type ImportContactsResult,
	type OtherContact,
	type SavedContact,
	type SavedContactInput,
	type ScreenerActionResult,
	type ScreenerSender,
	type AttachmentInfo,
	type BlockedSender,
	type Contact,
	type CreateDraftRequest,
	DEFAULT_RETENTION,
	DEFAULT_VACATION,
	type DraftDetail,
	type DraftFields,
	type EmailAddress,
	type FilterActions,
	type FilterPreview,
	type Label,
	MANAGED_LABELS,
	MAX_SCHEDULE_MS,
	SCHEDULE_MARGIN_MS,
	type MailboxEvent,
	type MailboxSettings,
	type MailboxUsage,
	type MailFilter,
	type MailMerge,
	type MailMergeSummary,
	type CreateMailMergeRequest,
	type RetentionPreview,
	type RetentionRunResult,
	type RetentionSettings,
	type MessageDetail,
	type MessageLabelChange,
	type ModifyResult,
	type ContactGroup,
	type ContactGroupInput,
	type ContactGroupSummary,
	SEND_LIMITS,
	type SendResult,
	type ThreadDetail,
	type ThreadPage,
	type ThreadSummary,
} from "../../shared/api";
import { parseSearch, type SearchQuery, type SearchTerm } from "../../shared/search";
import {
	AUTH_METHODS,
	analyticsWindow,
	authBucket,
	dayKey,
	rate,
	type AnalyticsAuthCounts,
	type AnalyticsDays,
	type AnalyticsResponse,
	type AnalyticsTimeseriesPoint,
	type AuthBucket,
	type AuthMethod,
} from "../../shared/analytics";
import { deliverySummary, latestStatus, type DeliveryEvent, type DeliveryEventType, type DeliverySource, type DeliveryStatus, type MessageDelivery } from "../../shared/delivery";
import { htmlToText, makeSnippet, normalizeSubject } from "../../workers/email/parse";
import { dataUrlSize } from "./files";
import { isValidAddress, normalizeAddress } from "../../shared/address";
import { renderMergeHtml, renderMergeTemplate } from "../../shared/merge";
import type { VCardContact } from "../../shared/vcard";

/**
 * One demo mailbox, in memory. Follows MailboxDO's rules (labels on messages,
 * threads carry their union, Trash/Spam hidden elsewhere, stars and unread on the
 * newest message, undo send, snooze) closely enough to look and feel the same.
 */

export class HttpError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

export interface StoredAttachment extends AttachmentInfo {
	dataUrl: string;
}

export interface StoredMessage {
	id: string;
	threadId: string;
	messageId: string | null;
	from: EmailAddress;
	to: EmailAddress[];
	cc: EmailAddress[];
	bcc: EmailAddress[];
	replyTo?: EmailAddress[];
	subject: string;
	text: string | null;
	html: string | null;
	sentAt: number;
	receivedAt: number;
	/** Where the envelope delivered it, without a plus tag; null for mail this mailbox sent. */
	deliveredTo: string | null;
	labels: Set<string>;
	attachments: StoredAttachment[];
	authResults: MessageDetail["authResults"];
	spamSignals?: MessageDetail["spamSignals"];
	hasRaw: boolean;
	sendAt: number | null;
	sendError: string | null;
	/** Draft version, bumped by each save so two windows don't clobber each other. */
	version: number;
}

interface StoredThread {
	id: string;
	/** When a woken snooze put it back at the top. */
	bumpedAt: number;
	snoozedUntil: number | null;
	/** The member who owns the conversation, or null. */
	assignedTo: string | null;
	notes: StoredNote[];
}

/** An internal note on a conversation, mirroring thread_notes. */
export interface StoredNote {
	id: string;
	threadId: string;
	author: string;
	body: string;
	/** Members named with @; the demo has no push service to notify them. */
	mentions: string[];
	createdAt: number;
}

/** A token's send waiting for a person, mirroring the approvals table. */
export interface StoredApproval {
	id: string;
	draftId: string;
	status: ApprovalStatus;
	requestedBy: string;
	requestedByToken: string | null;
	createdAt: number;
	decidedBy: string | null;
	decidedAt: number | null;
	error: string | null;
	/** Same idea as the real binding: a digest of what the person was shown. */
	binding: string | null;
}

const SYSTEM_LABELS = ["INBOX", "SENT", "DRAFT", "SPAM", "TRASH", "STARRED", "IMPORTANT", "UNREAD", "OUTBOX", "SNOOZED", "MUTED", "SCREENER"];
const LATEST_MESSAGE_ONLY = new Set(["STARRED", "UNREAD"]);
const RESERVED_LABEL_NAMES = new Set(["inbox", "sent", "draft", "drafts", "spam", "trash", "starred", "important", "unread", "all mail", "all", "muted", "screener"]);
const MAX_LABEL_DEPTH = 3;

/** Same rules as MailboxDO: trim segments, reject reserved or too-deep paths. */
function normalizeLabelName(raw: string): string {
	const segments = raw
		.split("/")
		.map((segment) => segment.trim())
		.filter(Boolean);
	if (!segments.length) throw new HttpError(400, "Label name is required");
	if (segments.length > MAX_LABEL_DEPTH) throw new HttpError(400, `A label can be at most ${MAX_LABEL_DEPTH} levels deep`);
	const reserved = segments.find((segment) => RESERVED_LABEL_NAMES.has(segment.toLowerCase()));
	if (reserved) throw new HttpError(400, `"${reserved}" is reserved`);
	return segments.join("/");
}
const DAY_MS = 86_400_000;
/** Invented links the demo says were followed, so Analytics has a Links table. */
const SEED_CLICK_URLS = [
	"https://example.com/project/notes",
	"https://example.com/blog/edge-rollout",
	"https://example.com/pricing",
];

const hiddenLabelsFor = (labelId: string): string[] =>
	labelId === "TRASH" ? [] : labelId === "SCREENER" ? ["TRASH", "SPAM"] : labelId === "SPAM" ? ["TRASH", "SCREENER"] : ["TRASH", "SPAM", "SCREENER"];

export const uid = () => crypto.randomUUID();

export class DemoMailbox {
	labels = new Map<string, { id: string; name: string; type: "system" | "user"; color: string | null }>();
	messages = new Map<string, StoredMessage>();
	threads = new Map<string, StoredThread>();
	filters: MailFilter[] = [];
	contacts = new Map<string, { name: string; address: string; sent: number; received: number; last: number }>();
	savedContacts: SavedContact[] = [];
	groups: ContactGroup[] = [];
	mailMerges: MailMerge[] = [];
	approvals: StoredApproval[] = [];
	settings: MailboxSettings = {
		signature: "",
		undoSendSeconds: 5,
		spamFilter: true,
		screener: false,
		vacation: DEFAULT_VACATION,
		agentSend: "approve",
		allowedRecipients: [],
		retention: DEFAULT_RETENTION,
		aliasIdentities: {},
		defaultFrom: null,
	};
	blockedSenders: BlockedSender[] = [];
	/** Verdicts from the Screener; blocked addresses also appear in blockedSenders. */
	screenerSenders = new Map<string, "allowed" | "blocked">();
	/** Aliases that deliver here; the world keeps the directory copy in sync. */
	aliases: string[] = [];
	/** Display names for those aliases; empty/absent uses `displayName`. */
	aliasNames: Record<string, string> = {};
	/** The delivery ledger, keyed by message id, mirroring delivery_events. */
	deliveryEvents = new Map<string, DeliveryEvent[]>();
	private listeners = new Set<(e: MailboxEvent) => void>();
	private sendTimers = new Map<string, ReturnType<typeof setTimeout>>();
	/** Called after a message goes out, so the demo world can deliver or answer it. */
	onSent?: (message: StoredMessage) => void;

	constructor(
		readonly id: string,
		readonly address: string,
		public displayName: string,
	) {
		for (const l of SYSTEM_LABELS) this.labels.set(l, { id: l, name: l, type: "system", color: null });
	}

	get me(): EmailAddress {
		return { name: this.displayName, address: this.address };
	}

	// ---- Events ------------------------------------------------------------

	subscribe(fn: (e: MailboxEvent) => void): () => void {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	broadcast(event: MailboxEvent) {
		for (const fn of this.listeners) setTimeout(() => fn(event), 0);
	}

	private changed(threadIds: Iterable<string>) {
		const ids = [...new Set(threadIds)];
		if (ids.length) this.broadcast({ type: "threads.changed", threadIds: ids });
	}

	// ---- Threads -------------------------------------------------------------

	private messagesOf(threadId: string): StoredMessage[] {
		return [...this.messages.values()]
			.filter((m) => m.threadId === threadId)
			.sort((a, b) => a.receivedAt - b.receivedAt || a.sentAt - b.sentAt);
	}

	private threadLabels(threadId: string): Set<string> {
		const set = new Set<string>();
		for (const m of this.messages.values()) if (m.threadId === threadId) for (const l of m.labels) set.add(l);
		return set;
	}

	// ---- Delivery ledger ------------------------------------------------------

	private eventsOf(messageId: string): DeliveryEvent[] {
		return this.deliveryEvents.get(messageId) ?? [];
	}

	/** Adds one event and returns it, like MailboxDO.recordDeliveryEvent. */
	recordDelivery(input: {
		messageId: string;
		type: DeliveryEventType;
		source: DeliverySource;
		recipient?: string | null;
		url?: string | null;
		errorCause?: string | null;
		errorDetail?: string | null;
		metadata?: Record<string, unknown> | null;
		occurredAt?: number;
	}): DeliveryEvent {
		const event: DeliveryEvent = {
			id: uid(),
			messageId: input.messageId,
			type: input.type,
			source: input.source,
			recipient: input.recipient ?? null,
			url: input.url ?? null,
			errorCause: input.errorCause ?? null,
			errorDetail: input.errorDetail ?? null,
			metadata: input.metadata ?? null,
			occurredAt: input.occurredAt ?? Date.now(),
		};
		this.deliveryEvents.set(input.messageId, [...this.eventsOf(input.messageId), event]);
		return event;
	}

	/** A believable history for a seeded sent message, so the Sent view has chips to show. */
	seedDelivery(messageId: string, sentAt: number, variant: number): void {
		const events = this.deliveryEvents.get(messageId) ?? [];
		const add = (type: DeliveryEventType, source: DeliverySource, occurredAt: number, extra: Partial<DeliveryEvent> = {}) =>
			events.push({
				id: uid(),
				messageId,
				type,
				source,
				recipient: null,
				url: null,
				errorCause: null,
				errorDetail: null,
				metadata: null,
				occurredAt,
				...extra,
			});
		add("queued", "send", sentAt - 6000);
		add("sent", "send", sentAt, { metadata: { messageId: `${messageId}@example.test` } });
		if (variant % 6 === 2) {
			add("bounced", "dsn", sentAt + 20_000, {
				recipient: "undeliverable@example.net",
				errorCause: "5.1.1",
				errorDetail: "550 5.1.1 The recipient does not exist",
			});
		} else {
			add("delivered", "provider", sentAt + 15_000);
			// Most mail here is opened, and some of it gets a link followed, so the
			// demo's Analytics page has engagement to show in every window.
			const hash = demoHash(messageId);
			const followLink = variant % 2 === 0 || hash % 3 === 0;
			if (followLink || variant % 2 === 1 || hash % 4 !== 0) add("opened", "pixel", sentAt + 4 * 60_000);
			if (followLink) {
				add("opened", "pixel", sentAt + 5 * 60_000);
				add("clicked", "redirect", sentAt + 6 * 60_000, {
					url: SEED_CLICK_URLS[hash % SEED_CLICK_URLS.length]!,
				});
			}
		}
		this.deliveryEvents.set(messageId, events);
	}

	/** The ledger for one message, as the delivery endpoint returns it. */
	getDelivery(messageId: string): MessageDelivery | null {
		if (!this.messages.has(messageId)) return null;
		const events = this.eventsOf(messageId);
		const summary = deliverySummary(events);
		// The cached status, mirroring messages.delivery_status.
		const message = this.messages.get(messageId)!;
		return { ...summary, status: this.deliveryStatus(message), events };
	}

	private deliveryStatus(m: StoredMessage): DeliveryStatus | null {
		const events = this.eventsOf(m.id);
		return events.length ? latestStatus(events) : null;
	}

	summary(threadId: string): ThreadSummary | null {
		const thread = this.threads.get(threadId);
		const messages = this.messagesOf(threadId);
		const latest = messages.at(-1);
		if (!thread || !latest) return null;
		const first = messages.reduce((a, m) => (m.sentAt < a.sentAt ? m : a));
		const participants: EmailAddress[] = [];
		for (const m of messages) if (!participants.some((p) => p.address === m.from.address)) participants.push(m.from);
		const labelIds = [...this.threadLabels(threadId)].sort();
		const outboxSends = messages.filter((m) => m.labels.has("OUTBOX") && m.sendAt !== null).map((m) => m.sendAt!);
		const scheduledFor = outboxSends.length ? Math.min(...outboxSends) : null;
		const scheduled = scheduledFor !== null && scheduledFor > Date.now() + SCHEDULE_MARGIN_MS ? scheduledFor : null;
		const newestSent = messages.filter((m) => m.labels.has("SENT")).at(-1);
		const delivery = newestSent ? deliverySummary(this.eventsOf(newestSent.id)) : { status: null, opened: false, clicked: false };
		return {
			id: threadId,
			subject: first.subject,
			snippet: makeSnippet(latest.text, latest.html),
			participants: participants.slice(0, 10),
			messageCount: messages.length,
			hasAttachments: messages.some((m) => m.attachments.some((a) => a.disposition === "attachment")),
			lastMessageAt: Math.max(latest.receivedAt, thread.bumpedAt),
			labelIds,
			unread: labelIds.includes("UNREAD"),
			snoozedUntil: thread.snoozedUntil,
			scheduledFor: scheduled,
			deliveryStatus: delivery.status,
			opened: delivery.opened,
			clicked: delivery.clicked,
			assignedTo: thread.assignedTo,
		};
	}

	private allSummaries(): ThreadSummary[] {
		return [...this.threads.keys()]
			.map((id) => this.summary(id))
			.filter((t): t is ThreadSummary => !!t)
			.sort((a, b) => b.lastMessageAt - a.lastMessageAt || (a.id < b.id ? 1 : -1));
	}

	private page(threads: ThreadSummary[], cursor: string | undefined, limit: number): ThreadPage {
		let start = 0;
		if (cursor) {
			const sep = cursor.indexOf("_");
			const at = Number(cursor.slice(0, sep));
			const id = cursor.slice(sep + 1);
			start = threads.findIndex((t) => t.lastMessageAt < at || (t.lastMessageAt === at && t.id < id));
			if (start === -1) start = threads.length;
		}
		const page = threads.slice(start, start + limit);
		const last = page.at(-1);
		return { threads: page, nextCursor: start + limit < threads.length && last ? `${last.lastMessageAt}_${last.id}` : null };
	}

	listLabels(): Label[] {
		const summaries = this.allSummaries();
		const labels = [...this.labels.values()];
		return labels
			.map((l) => {
				const hidden = hiddenLabelsFor(l.id);
				const inLabel = summaries.filter((t) => t.labelIds.includes(l.id) && !t.labelIds.some((x) => hidden.includes(x)));
				const prefix = `${l.name.toLowerCase()}/`;
				const subtree = new Set([l.id, ...labels.filter((c) => c.type === "user" && c.name.toLowerCase().startsWith(prefix)).map((c) => c.id)]);
				const rollup = summaries.filter((t) => !t.labelIds.some((x) => hidden.includes(x)) && t.labelIds.some((id) => subtree.has(id)));
				return {
					...l,
					total: inLabel.length,
					unread: inLabel.filter((t) => t.unread).length,
					rollupTotal: l.type === "user" ? rollup.length : inLabel.length,
					rollupUnread: l.type === "user" ? rollup.filter((t) => t.unread).length : inLabel.filter((t) => t.unread).length,
				};
			})
			.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) : a.type === "system" ? -1 : 1));
	}

	listThreads(labelId: string, cursor: string | undefined, limit: number, viewer = ""): ThreadPage {
		const hidden = hiddenLabelsFor(labelId);
		const threads = this.allSummaries().filter((t) => {
			if (labelId === ASSIGNED_MAIL) {
				return !!viewer && t.assignedTo?.toLowerCase() === viewer.toLowerCase() && !t.labelIds.some((x) => hidden.includes(x));
			}
			return (labelId === ALL_MAIL || t.labelIds.includes(labelId)) && !t.labelIds.some((x) => hidden.includes(x));
		});
		return this.page(threads, cursor, limit);
	}

	getThread(threadId: string): ThreadDetail | null {
		const thread = this.summary(threadId);
		if (!thread) return null;
		const messages = this.messagesOf(threadId).sort((a, b) => a.sentAt - b.sentAt || a.receivedAt - b.receivedAt);
		return { thread, messages: messages.map((m) => this.detail(m)), earlierCursor: null, notes: this.threads.get(threadId)?.notes ?? [] };
	}

	/** Gives a conversation to a member (or clears it). */
	assignThread(threadId: string, to: string | null): void {
		const thread = this.threads.get(threadId);
		if (!thread) throw new HttpError(404, "Conversation not found");
		thread.assignedTo = to === null ? null : to.trim().toLowerCase();
		this.changed([threadId]);
	}

	addThreadNote(threadId: string, author: string, body: string, mentions: string[] = []): StoredNote {
		const thread = this.threads.get(threadId);
		if (!thread) throw new HttpError(404, "Conversation not found");
		const text = body.trim();
		if (!text) throw new HttpError(400, "A note can't be empty");
		const named = [...new Set(mentions.map((address) => address.trim().toLowerCase()).filter(Boolean))];
		const note = {
			id: `note-${uid().slice(0, 8)}`,
			threadId,
			author: author.trim().toLowerCase(),
			body: text,
			mentions: named,
			createdAt: Date.now(),
		};
		thread.notes.push(note);
		this.changed([threadId]);
		return note;
	}

	deleteThreadNote(threadId: string, noteId: string, actor: string, moderate: boolean): void {
		const thread = this.threads.get(threadId);
		const note = thread?.notes.find((n) => n.id === noteId);
		if (!thread || !note) throw new HttpError(404, "Note not found");
		if (!moderate && note.author !== actor.trim().toLowerCase()) throw new HttpError(403, "You can only delete your own notes");
		thread.notes = thread.notes.filter((n) => n.id !== noteId);
		this.changed([threadId]);
	}

	clearAssignments(address: string): void {
		const wanted = address.trim().toLowerCase();
		const changed: string[] = [];
		for (const thread of this.threads.values()) {
			if (thread.assignedTo?.toLowerCase() === wanted) {
				thread.assignedTo = null;
				changed.push(thread.id);
			}
		}
		this.changed(changed);
	}

	/** Stops filters routing to somebody who can no longer work in the mailbox. */
	clearFilterAssignments(address: string): void {
		const wanted = address.trim().toLowerCase();
		for (const filter of this.filters) {
			if (filter.actions.assignTo?.toLowerCase() === wanted) filter.actions = { ...filter.actions, assignTo: null };
		}
	}

	detail(m: StoredMessage): MessageDetail {
		return {
			id: m.id,
			threadId: m.threadId,
			messageId: m.messageId,
			from: m.from,
			to: m.to,
			cc: m.cc,
			bcc: m.bcc,
			replyTo: m.replyTo ?? [],
			subject: m.subject,
			snippet: makeSnippet(m.text, m.html),
			sentAt: m.sentAt,
			receivedAt: m.receivedAt,
			text: m.text,
			html: m.html,
			labelIds: [...m.labels].sort(),
			attachments: m.attachments.map(({ dataUrl: _, ...a }) => a),
			authResults: m.authResults,
			spamSignals: m.spamSignals ?? null,
			openTracking: null,
			delivery: m.labels.has("SENT") ? deliverySummary(this.eventsOf(m.id)) : null,
			deliveredTo: m.deliveredTo,
			hasRaw: m.hasRaw,
		};
	}

	// ---- Search ----------------------------------------------------------------

	search(query: string, cursor: string | undefined, limit: number, tzOffsetMinutes: number, viewer = ""): ThreadPage {
		const parsed = parseSearch(query);
		if (!parsed.length) return { threads: [], nextCursor: null };
		const scoped = this.scopeOf(parsed);
		const scope = scoped.scope;
		// Assignment belongs to the conversation, so handle it after the message match.
		const assigned: SearchTerm[] = [];
		const groups = scoped.groups.filter((group) => {
			if (group.length === 1 && group[0]!.key === "assigned") {
				assigned.push(group[0]!);
				return false;
			}
			return true;
		});
		const hidden = scope === "ANYWHERE" ? [] : hiddenLabelsFor(scope === "ALL" ? ALL_MAIL : scope);
		const matching = new Set<string>();
		if (groups.length) {
			for (const m of this.messages.values()) if (this.matches(m, groups, tzOffsetMinutes)) matching.add(m.threadId);
		} else {
			for (const id of this.threads.keys()) matching.add(id);
		}
		const assignedOk = (t: ThreadSummary) =>
			assigned.every((term) => {
				const actual = t.assignedTo?.toLowerCase() ?? null;
				const result =
					term.value === "none"
						? actual === null
						: term.value === "any"
							? actual !== null
							: actual === (term.value === "me" ? viewer.toLowerCase() : term.value);
				return result !== term.negate;
			});
		const threads = this.allSummaries().filter(
			(t) =>
				matching.has(t.id) &&
				assignedOk(t) &&
				(scope === "ALL" || scope === "ANYWHERE" || t.labelIds.includes(scope)) &&
				!t.labelIds.some((x) => hidden.includes(x)),
		);
		return this.page(threads, cursor, limit);
	}

	private folderId(value: string): string | null {
		const folders: Record<string, string> = {
			inbox: "INBOX", sent: "SENT", draft: "DRAFT", drafts: "DRAFT", spam: "SPAM", trash: "TRASH", bin: "TRASH",
			starred: "STARRED", important: "IMPORTANT", all: "ALL", anywhere: "ANYWHERE", outbox: "OUTBOX", scheduled: "OUTBOX",
			snoozed: "SNOOZED", muted: "MUTED", screener: "SCREENER",
		};
		return folders[value] ?? this.userLabelId(value);
	}

	private userLabelId(name: string): string | null {
		const wanted = name.toLowerCase();
		for (const l of this.labels.values()) {
			const n = l.name.toLowerCase();
			if (l.type === "user" && (n === wanted || n.replace(/\s+/g, "-") === wanted)) return l.id;
		}
		return null;
	}

	private scopeOf(query: SearchQuery): { scope: string; groups: SearchQuery } {
		let scope = "ALL";
		const groups = query.filter((group) => {
			const t = group[0]!;
			if (group.length === 1 && t.key === "in" && !t.negate) {
				const folder = this.folderId(t.value);
				if (folder) {
					scope = folder;
					return false;
				}
			}
			return true;
		});
		return { scope, groups };
	}

	matches(m: StoredMessage, groups: SearchQuery, tzOffsetMinutes: number): boolean {
		return groups.every((group) => group.some((t) => this.matchTerm(m, t, tzOffsetMinutes) !== t.negate));
	}

	private matchTerm(m: StoredMessage, t: SearchTerm, tz: number): boolean {
		const people = (list: EmailAddress[]) => list.map((p) => `${p.name} ${p.address}`).join(" ");
		const text = (s: string) => {
			const v = t.value.toLowerCase();
			if (!/[\p{L}\p{N}]/u.test(v)) return false;
			const hay = s.toLowerCase();
			if (t.phrase) return hay.includes(v);
			const re = new RegExp(`(^|[^\\p{L}\\p{N}])${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "u");
			return re.test(hay);
		};
		const size = (m.text?.length ?? 0) + (m.html?.length ?? 0) + m.attachments.reduce((n, a) => n + a.size, 0);
		const date = (v: string) => {
			const d = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(v);
			return d ? Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3])) + tz * 60_000 : null;
		};
		const age = (v: string) => {
			const a = /^(\d{1,5})([dwmy])$/.exec(v);
			return a ? Number(a[1]) * { d: 1, w: 7, m: 30, y: 365 }[a[2] as "d"] * DAY_MS : null;
		};
		const bytes = (v: string) => {
			const s = /^(\d+(?:\.\d+)?)(b|k|kb|m|mb)?$/.exec(v);
			return s ? Number(s[1]) * ({ b: 1, k: 1024, kb: 1024, m: 1048576, mb: 1048576 }[s[2] as "b"] ?? 1) : null;
		};
		switch (t.key) {
			case null:
				return text([m.subject, people([m.from]), people([...m.to, ...m.cc, ...m.bcc]), m.text ?? "", m.attachments.map((a) => a.filename).join(" ")].join(" \n "));
			case "from":
				return text(people([m.from]));
			case "to":
			case "cc":
			case "bcc":
				return text(people([...m.to, ...m.cc, ...m.bcc]));
			case "subject":
				return text(m.subject);
			case "filename":
				return text(m.attachments.map((a) => a.filename).join(" "));
			case "has":
				if (t.value === "attachment" || t.value === "attachments") return m.attachments.some((a) => a.disposition === "attachment");
				if (t.value === "userlabels") return [...m.labels].some((l) => this.labels.get(l)?.type === "user");
				if (t.value === "nouserlabels") return ![...m.labels].some((l) => this.labels.get(l)?.type === "user");
				return false;
			case "is": {
				const states: Record<string, [string, boolean]> = {
					unread: ["UNREAD", true], read: ["UNREAD", false], starred: ["STARRED", true], unstarred: ["STARRED", false],
					important: ["IMPORTANT", true], draft: ["DRAFT", true], sent: ["SENT", true], snoozed: ["SNOOZED", true],
					muted: ["MUTED", true],
				};
				const s = states[t.value];
				return s ? m.labels.has(s[0]) === s[1] : false;
			}
			case "in":
			case "label": {
				const id = t.key === "in" ? this.folderId(t.value) : this.userLabelId(t.value);
				if (id === "ALL" || id === "ANYWHERE") return true;
				return id ? m.labels.has(id) : false;
			}
			case "before":
			case "older":
			case "after":
			case "newer": {
				const at = date(t.value);
				if (at === null) return false;
				return t.key === "before" || t.key === "older" ? m.receivedAt < at : m.receivedAt >= at;
			}
			case "older_than":
			case "newer_than": {
				const a = age(t.value);
				if (a === null) return false;
				return t.key === "older_than" ? m.receivedAt < Date.now() - a : m.receivedAt >= Date.now() - a;
			}
			case "larger":
			case "smaller": {
				const b = bytes(t.value);
				if (b === null) return false;
				return t.key === "larger" ? size > b : size < b;
			}
			case "assigned":
				// Handled on the thread, not per message (see search()).
				return false;
		}
	}

	// ---- Label changes ----------------------------------------------------------

	private checkLabelIds(ids: string[]) {
		if (ids.some((id) => (MANAGED_LABELS as readonly string[]).includes(id))) throw new HttpError(400, "Sent and Drafts are managed automatically");
		if (ids.some((id) => !this.labels.has(id))) throw new HttpError(400, "Unknown label");
	}

	private applyChanges(entries: MessageLabelChange[]): ModifyResult {
		const changes: MessageLabelChange[] = [];
		const threadIds = new Set<string>();
		for (const e of entries) {
			const m = this.messages.get(e.messageId);
			if (!m) continue;
			const added = e.addLabelIds.filter((l) => !m.labels.has(l) && m.labels.add(l));
			const removed = e.removeLabelIds.filter((l) => m.labels.delete(l));
			if (added.length || removed.length) {
				changes.push({ messageId: m.id, addLabelIds: added, removeLabelIds: removed });
				threadIds.add(m.threadId);
			}
		}
		this.changed(threadIds);
		return { changes, threadIds: [...threadIds] };
	}

	modifyThreads(threadIds: string[], add: string[] = [], remove: string[] = []): ModifyResult {
		this.checkLabelIds([...add, ...remove]);
		const entries: MessageLabelChange[] = [];
		for (const threadId of threadIds) {
			const msgs = this.messagesOf(threadId);
			const latest = msgs.filter((m) => !m.labels.has("DRAFT") && !m.labels.has("OUTBOX")).at(-1);
			for (const m of msgs) {
				entries.push({ messageId: m.id, addLabelIds: add.filter((l) => !LATEST_MESSAGE_ONLY.has(l) || latest?.id === m.id), removeLabelIds: remove });
			}
		}
		const result = this.applyChanges(entries);
		if (add.some((l) => l === "INBOX" || l === "TRASH" || l === "SPAM")) this.changed(this.cancelSnoozes(threadIds));
		return result;
	}

	modifyMessages(changes: MessageLabelChange[]): ModifyResult {
		this.checkLabelIds(changes.flatMap((c) => [...c.addLabelIds, ...c.removeLabelIds]));
		return this.applyChanges(changes);
	}

	deleteThreads(threadIds: string[]): { threadIds: string[] } {
		const ids = threadIds.filter((id) => {
			const labels = this.threadLabels(id);
			return labels.has("TRASH") || labels.has("SPAM");
		});
		for (const id of ids) {
			// Only the trashed messages go; the rest of the conversation stays.
			for (const m of this.messagesOf(id)) if (m.labels.has("TRASH") || m.labels.has("SPAM")) {
				this.messages.delete(m.id);
				this.deliveryEvents.delete(m.id);
			}
			if (!this.messagesOf(id).length) this.threads.delete(id);
		}
		this.changed(ids);
		return { threadIds: ids };
	}

	// ---- Labels --------------------------------------------------------------------

	private checkLabelName(name: string, exceptId?: string) {
		for (const l of this.labels.values()) {
			if (l.id !== exceptId && l.type === "user" && l.name.toLowerCase() === name.toLowerCase()) throw new HttpError(409, `A label named "${name}" already exists`);
		}
	}

	private ensureLabelAncestors(name: string) {
		const segments = name.split("/");
		for (let depth = 1; depth < segments.length; depth++) {
			const parent = segments.slice(0, depth).join("/");
			if (![...this.labels.values()].some((l) => l.name.toLowerCase() === parent.toLowerCase())) {
				const label = { id: `lbl-${uid().slice(0, 8)}`, name: parent, type: "user" as const, color: null };
				this.labels.set(label.id, label);
			}
		}
	}

	createLabel(raw: string, color: string | null): Label {
		const name = normalizeLabelName(raw);
		this.checkLabelName(name);
		this.ensureLabelAncestors(name);
		const label = { id: `lbl-${uid().slice(0, 8)}`, name, type: "user" as const, color };
		this.labels.set(label.id, label);
		return { ...label, total: 0, unread: 0, rollupTotal: 0, rollupUnread: 0 };
	}

	updateLabel(id: string, patch: { name?: string; color?: string | null }) {
		const label = this.labels.get(id);
		if (!label || label.type !== "user") throw new HttpError(404, "Label not found");
		if (patch.name !== undefined) {
			const name = normalizeLabelName(patch.name);
			const prefix = `${label.name.toLowerCase()}/`;
			const subtree = [...this.labels.values()].filter((l) => l.type === "user" && (l.id === id || l.name.toLowerCase().startsWith(prefix)));
			const ids = new Set(subtree.map((l) => l.id));
			const next = subtree.map((l) => ({
				label: l,
				name: l.id === id ? name : name + l.name.slice(label.name.length),
			}));
			for (const row of next) {
				const clean = normalizeLabelName(row.name);
				row.name = clean;
				for (const other of this.labels.values()) {
					if (!ids.has(other.id) && other.type === "user" && other.name.toLowerCase() === clean.toLowerCase()) {
						throw new HttpError(409, `A label named "${other.name}" already exists`);
					}
				}
			}
			this.ensureLabelAncestors(name);
			for (const row of next) row.label.name = row.name;
		}
		if (patch.color !== undefined) label.color = patch.color;
		this.changed([]);
	}

	deleteLabel(id: string) {
		const label = this.labels.get(id);
		if (!label || label.type !== "user") throw new HttpError(404, "Label not found");
		const prefix = `${label.name.toLowerCase()}/`;
		const ids = new Set(
			[...this.labels.values()].filter((l) => l.type === "user" && (l.id === id || l.name.toLowerCase().startsWith(prefix))).map((l) => l.id),
		);
		const touched = new Set<string>();
		for (const m of this.messages.values()) {
			for (const labelId of ids) if (m.labels.delete(labelId)) touched.add(m.threadId);
		}
		for (const labelId of ids) this.labels.delete(labelId);
		this.filters = this.filters.filter((f) => f.actions.labelId === null || !ids.has(f.actions.labelId));
		this.changed(touched);
	}

	// ---- Settings ---------------------------------------------------------------------

	updateSettings(patch: Partial<MailboxSettings>): MailboxSettings {
		this.settings = {
			...this.settings,
			...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
			vacation: { ...this.settings.vacation, ...patch.vacation },
			retention: { ...this.settings.retention, ...patch.retention },
		};
		return this.settings;
	}

	/** Drops an alias's writing identity after the demo directory removes it. */
	forgetAlias(address: string): void {
		const normalized = normalizeAddress(address);
		const identities = { ...this.settings.aliasIdentities };
		delete identities[normalized];
		this.settings = {
			...this.settings,
			aliasIdentities: identities,
			defaultFrom: this.settings.defaultFrom === normalized ? null : this.settings.defaultFrom,
		};
	}

	usage(): MailboxUsage {
		let bytes = 0;
		for (const m of this.messages.values()) bytes += (m.html?.length ?? 0) + (m.text?.length ?? 0) + m.attachments.reduce((n, a) => n + a.size, 0);
		return {
			messages: this.messages.size,
			messageBytes: bytes,
			messageLimitBytes: 50 * 1024 ** 3,
			databaseBytes: Math.round(bytes * 0.6) + 98_304,
			databaseLimitBytes: 9 * 1024 ** 3,
			snapshotCount: 0,
			snapshotBytes: 0,
		};
	}

	/** What a retention policy would change in the demo, mirroring the Worker's SQL. */
	previewRetention(policy: Pick<RetentionSettings, "archiveAfterDays" | "trashAfterDays" | "keepStarred">): RetentionPreview {
		const now = Date.now();
		const trashCutoff = policy.trashAfterDays === null ? null : now - policy.trashAfterDays * DAY_MS;
		const archiveCutoff = policy.archiveAfterDays === null ? null : now - policy.archiveAfterDays * DAY_MS;
		const eligible = [...this.threads.keys()].map((id) => this.summary(id)).filter((t) => !!t);
		const isEligible = (thread: NonNullable<(typeof eligible)[number]>) =>
			!thread.labelIds.some((label) => ["TRASH", "SPAM", "SCREENER", "SNOOZED"].includes(label)) &&
			!(policy.keepStarred && thread.labelIds.includes("STARRED")) &&
			this.messagesOf(thread.id).some((m) => !m.labels.has("DRAFT") && !m.labels.has("OUTBOX"));
		const trash = eligible.filter(
			(thread) => isEligible(thread) && trashCutoff !== null && thread.lastMessageAt <= trashCutoff,
		);
		const archive = eligible.filter(
			(thread) =>
				isEligible(thread) &&
				thread.labelIds.includes("INBOX") &&
				archiveCutoff !== null &&
				thread.lastMessageAt <= archiveCutoff &&
				(trashCutoff === null || thread.lastMessageAt > trashCutoff),
		);
		const stats = (threads: typeof eligible) =>
			threads.reduce(
				(total, thread) => {
					for (const m of this.messagesOf(thread.id)) {
						if (m.labels.has("DRAFT") || m.labels.has("OUTBOX")) continue;
						total.messages++;
						total.bytes += (m.html?.length ?? 0) + (m.text?.length ?? 0) + m.attachments.reduce((n, a) => n + a.size, 0);
					}
					return total;
				},
				{ messages: 0, bytes: 0 },
			);
		const trashStats = stats(trash);
		return {
			archive: { conversations: archive.length, messages: stats(archive).messages },
			trash: { conversations: trash.length, messages: trashStats.messages, bytes: trashStats.bytes },
			subjects: [...trash, ...archive].slice(0, 3).map((thread) => thread.subject),
			truncated: false,
		};
	}

	/** One retention pass, without the Worker's batching; used by "Clean up now" in the demo. */
	runRetention(): RetentionRunResult {
		const policy = this.settings.retention;
		if (!policy.enabled) return { archived: 0, trashed: 0, more: false };
		const preview = this.previewRetention(policy);
		const eligible = [...this.threads.keys()].map((id) => this.summary(id)).filter((t) => !!t);
		const now = Date.now();
		const trashCutoff = policy.trashAfterDays === null ? null : now - policy.trashAfterDays * DAY_MS;
		const archiveCutoff = policy.archiveAfterDays === null ? null : now - policy.archiveAfterDays * DAY_MS;
		const trashed = eligible
			.filter((thread) => this.isRetentionEligible(thread, policy) && trashCutoff !== null && thread.lastMessageAt <= trashCutoff)
			.map((thread) => thread.id);
		if (trashed.length) {
			for (const m of this.messagesOfMany(trashed)) {
				m.labels.add("TRASH");
				m.labels.delete("INBOX");
			}
			this.changed(trashed);
		}
		const archived = eligible
			.filter(
				(thread) =>
					this.isRetentionEligible(thread, policy) &&
					thread.labelIds.includes("INBOX") &&
					archiveCutoff !== null &&
					thread.lastMessageAt <= archiveCutoff &&
					(trashCutoff === null || thread.lastMessageAt > trashCutoff),
			)
			.map((thread) => thread.id);
		if (archived.length) {
			for (const m of this.messagesOfMany(archived)) m.labels.delete("INBOX");
			this.changed(archived);
		}
		return { archived: archived.length, trashed: trashed.length, more: preview.truncated };
	}

	private isRetentionEligible(thread: ThreadSummary, policy: Pick<RetentionSettings, "keepStarred">): boolean {
		return (
			!thread.labelIds.some((label) => ["TRASH", "SPAM", "SCREENER", "SNOOZED"].includes(label)) &&
			!(policy.keepStarred && thread.labelIds.includes("STARRED")) &&
			this.messagesOf(thread.id).some((m) => !m.labels.has("DRAFT") && !m.labels.has("OUTBOX"))
		);
	}

	private messagesOfMany(threadIds: string[]) {
		return threadIds.flatMap((id) => this.messagesOf(id));
	}

	/**
	 * The Analytics contract, computed from the demo messages the same way the
	 * mailbox's SQL aggregates do. Opens and clicks come from the seeded delivery
	 * ledger; auth verdicts are taken from the message, with a deterministic
	 * splash of variety so every bucket has a chance to show.
	 */
	analytics(options: { days: AnalyticsDays; tzOffsetMinutes: number }): AnalyticsResponse {
		const window = analyticsWindow(options.days, options.tzOffsetMinutes, Date.now());
		const inWindow = (at: number) => at >= window.start && at < window.end;
		const all = [...this.messages.values()];
		const sentMessages = all.filter((m) => m.labels.has("SENT") && inWindow(m.sentAt));
		const receivedMessages = all.filter(
			(m) => !m.labels.has("SENT") && !m.labels.has("DRAFT") && !m.labels.has("OUTBOX") && inWindow(m.receivedAt),
		);

		const lastOf = (events: DeliveryEvent[], type: DeliveryEventType) => {
			const matching = events.filter((event) => event.type === type);
			return matching.length ? Math.max(...matching.map((event) => event.occurredAt)) : null;
		};
		const sent = sentMessages.length;
		const received = receivedMessages.length;
		let delivered = 0;
		let bounced = 0;
		let failed = 0;
		let rejected = 0;
		let complained = 0;
		let pending = 0;
		let opened = 0;
		let clicked = 0;

		const points = new Map<string, AnalyticsTimeseriesPoint>(
			window.dates.map((date) => [date, { date, sent: 0, delivered: 0, bounced: 0, failed: 0, opened: 0, clicked: 0, received: 0 }]),
		);
		for (const message of sentMessages) {
			const status = this.deliveryStatus(message);
			if (status === "delivered") delivered++;
			else if (status === "bounced") bounced++;
			else if (status === "failed") failed++;
			else if (status === "rejected") rejected++;
			else if (status === "complained") complained++;
			else pending++;
			const events = this.eventsOf(message.id);
			const wasOpened = events.some((event) => event.type === "opened");
			const wasClicked = events.some((event) => event.type === "clicked");
			if (wasOpened) opened++;
			if (wasClicked) clicked++;

			const point = points.get(dayKey(message.sentAt, options.tzOffsetMinutes))!;
			point.sent++;
			if (status === "delivered") point.delivered++;
			if (status === "bounced") point.bounced++;
			if (status === "failed") point.failed++;
			if (wasOpened) point.opened++;
			if (wasClicked) point.clicked++;
		}
		for (const message of receivedMessages) {
			points.get(dayKey(message.receivedAt, options.tzOffsetMinutes))!.received++;
		}

		const folders = { inbox: 0, spam: 0, screener: 0, trash: 0, archive: 0 };
		let unread = 0;
		const auth = Object.fromEntries(
			AUTH_METHODS.map((method) => [method, { pass: 0, fail: 0, none: 0, other: 0 }]),
		) as Record<AuthMethod, AnalyticsAuthCounts>;
		const senders = new Map<string, AnalyticsResponse["inbound"]["topSenders"][number]>();
		const recipients = new Map<string, number>();
		for (const message of receivedMessages) {
			if (message.labels.has("INBOX")) folders.inbox++;
			else if (message.labels.has("SPAM")) folders.spam++;
			else if (message.labels.has("SCREENER")) folders.screener++;
			else if (message.labels.has("TRASH")) folders.trash++;
			else folders.archive++;
			if (message.labels.has("UNREAD")) unread++;
			for (const method of AUTH_METHODS) auth[method][this.demoVerdict(message, method)]++;

			const address = normalizeAddress(message.from.address);
			const sender = senders.get(address) ?? { address, name: message.from.name, count: 0, lastAt: 0 };
			sender.count++;
			if (message.receivedAt >= sender.lastAt) {
				sender.lastAt = message.receivedAt;
				sender.name = message.from.name || sender.name;
			}
			senders.set(address, sender);
			const deliveredTo = message.deliveredTo ?? this.address;
			recipients.set(deliveredTo, (recipients.get(deliveredTo) ?? 0) + 1);
		}

		const messages = [...sentMessages]
			.sort((a, b) => b.sentAt - a.sentAt || (a.id < b.id ? 1 : -1))
			.slice(0, 100)
			.map((message) => {
				const events = this.eventsOf(message.id);
				return {
					id: message.id,
					threadId: message.threadId,
					subject: message.subject,
					sentAt: message.sentAt,
					recipientCount: message.to.length + message.cc.length + message.bcc.length,
					status: this.deliveryStatus(message),
					opens: events.filter((event) => event.type === "opened").length,
					lastOpenedAt: lastOf(events, "opened"),
					clicks: events.filter((event) => event.type === "clicked").length,
					lastClickedAt: lastOf(events, "clicked"),
				};
			});

		const links = new Map<string, AnalyticsResponse["engagement"]["links"][number]>();
		for (const message of sentMessages) {
			for (const event of this.eventsOf(message.id)) {
				if (event.type !== "clicked" || !event.url) continue;
				const link = links.get(event.url) ?? { url: event.url, clicks: 0, lastClickedAt: 0 };
				link.clicks++;
				link.lastClickedAt = Math.max(link.lastClickedAt, event.occurredAt);
				links.set(event.url, link);
			}
		}

		const openRate = rate(opened, delivered || sent);
		const clickRate = rate(clicked, delivered || sent);
		const attachments = all.reduce(
			(total, message) => {
				for (const attachment of message.attachments) {
					total.count++;
					total.bytes += attachment.size;
				}
				return total;
			},
			{ count: 0, bytes: 0 },
		);

		return {
			window,
			overview: {
				sent,
				delivered,
				bounced,
				failed,
				rejected,
				complained,
				pending,
				opened,
				clicked,
				received,
				rates: {
					delivery: rate(delivered, sent),
					bounce: rate(bounced, sent),
					complaint: rate(complained, sent),
					open: openRate,
					click: clickRate,
				},
				timeseries: window.dates.map((date) => points.get(date)!),
			},
			engagement: {
				totals: { sent, delivered, opened, clicked, openRate, clickRate },
				messages,
				links: [...links.values()].sort((a, b) => b.lastClickedAt - a.lastClickedAt || a.url.localeCompare(b.url)).slice(0, 50),
			},
			inbound: {
				received,
				unread,
				folders,
				auth,
				topSenders: [...senders.values()]
					.sort((a, b) => b.count - a.count || b.lastAt - a.lastAt || a.address.localeCompare(b.address))
					.slice(0, 20),
				topRecipients: [...recipients]
					.map(([address, count]) => ({ address, count }))
					.sort((a, b) => b.count - a.count || a.address.localeCompare(b.address))
					.slice(0, 10),
			},
			usage: { ...this.usage(), attachments, sent, received },
		};
	}

	/** The stored verdict, with demo-only variety so the histogram isn't one colour. */
	private demoVerdict(message: StoredMessage, method: AuthMethod): AuthBucket {
		if (message.labels.has("SPAM")) return method === "dkim" ? "none" : "fail";
		const hash = demoHash(`${message.id}:${method}`);
		if (hash % 37 === 0) return "none";
		if (hash % 41 === 0) return "other";
		return authBucket(message.authResults?.[method]);
	}

	// ---- Contacts -------------------------------------------------------------------------

	recordContacts(people: EmailAddress[], direction: "sent" | "received", at: number) {
		for (const p of people) {
			if (p.address === this.address) continue;
			const c = this.contacts.get(p.address) ?? { name: p.name, address: p.address, sent: 0, received: 0, last: 0 };
			c.name = p.name || c.name;
			c[direction]++;
			c.last = Math.max(c.last, at);
			this.contacts.set(p.address, c);
		}
	}

	// ---- Spam -------------------------------------------------------------------------------------

	isBlocked(address: string): boolean {
		const value = address.toLowerCase();
		const domain = value.split("@")[1] ?? "";
		return this.blockedSenders.some((b) => b.value === value || (b.kind === "domain" && b.value === domain));
	}

	blockSender(value: string): BlockedSender {
		const clean = value.trim().toLowerCase().replace(/^@/, "");
		const kind: BlockedSender["kind"] = clean.includes("@") ? "address" : "domain";
		if (!clean || (kind === "address" ? !isValidAddress(clean) : !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(clean))) {
			throw new HttpError(400, "Enter a valid email address or domain");
		}
		const existing = this.blockedSenders.find((b) => b.value === clean);
		if (existing) return existing;
		const row: BlockedSender = { id: uid(), kind, value: clean, createdAt: Date.now() };
		this.blockedSenders.push(row);
		return row;
	}

	unblockSender(id: string) {
		const before = this.blockedSenders.length;
		this.blockedSenders = this.blockedSenders.filter((b) => b.id !== id);
		if (this.blockedSenders.length === before) throw new HttpError(404, "Blocked sender not found");
	}

	// ---- Screener ---------------------------------------------------------------------------------

	/** First-time senders waiting in the Screener, newest first. */
	listScreener(): ScreenerSender[] {
		const groups = new Map<string, ScreenerSender>();
		for (const m of this.messages.values()) {
			if (!m.labels.has("SCREENER") || m.labels.has("TRASH") || m.labels.has("SPAM")) continue;
			const sender = normalizeAddress(m.from.address);
			const attachments = m.attachments.some((a) => a.disposition === "attachment");
			const existing = groups.get(sender);
			if (!existing) {
				groups.set(sender, {
					sender,
					name: m.from.name || "",
					count: 1,
					latestSubject: m.subject,
					latestAt: m.receivedAt,
					firstAt: m.receivedAt,
					hasAttachments: attachments,
				});
				continue;
			}
			existing.count += 1;
			existing.firstAt = Math.min(existing.firstAt, m.receivedAt);
			existing.hasAttachments ||= attachments;
			if (m.receivedAt >= existing.latestAt) {
				existing.latestAt = m.receivedAt;
				existing.latestSubject = m.subject;
				existing.name = m.from.name || existing.name;
			}
		}
		return [...groups.values()].sort((a, b) => b.latestAt - a.latestAt || a.sender.localeCompare(b.sender));
	}

	/** The Screener conversations from one sender. */
	screenerThreads(rawSender: string): ThreadPage {
		const sender = normalizeAddress(rawSender);
		const ids = new Set(
			[...this.messages.values()]
				.filter((m) => m.labels.has("SCREENER") && normalizeAddress(m.from.address) === sender)
				.map((m) => m.threadId),
		);
		const threads = this.allSummaries().filter(
			(t) => ids.has(t.id) && !t.labelIds.some((l) => l === "TRASH" || l === "SPAM"),
		);
		return { threads, nextCursor: null };
	}

	/** Allow or block a first-time sender, moving their screened mail. */
	screenerAction(rawSender: string, action: "allow" | "block"): ScreenerActionResult {
		const sender = normalizeAddress(rawSender);
		if (!isValidAddress(sender)) throw new HttpError(400, "Enter a valid email address");
		this.screenerSenders.set(sender, action === "allow" ? "allowed" : "blocked");
		if (action === "allow") {
			this.blockedSenders = this.blockedSenders.filter((b) => !(b.kind === "address" && b.value === sender));
		} else {
			this.blockSender(sender);
		}
		const touched = new Set<string>();
		let moved = 0;
		for (const m of this.messages.values()) {
			if (!m.labels.has("SCREENER") || normalizeAddress(m.from.address) !== sender) continue;
			m.labels.delete("SCREENER");
			if (action === "allow") {
				m.labels.add("INBOX");
			} else {
				m.labels.delete("INBOX");
				m.labels.add("SPAM");
				m.spamSignals = { blocked: true, authentication: false, reasons: ["You blocked this sender"] };
			}
			touched.add(m.threadId);
			moved++;
		}
		this.changed(touched);
		return { moved };
	}

	/** Whether a first-contact sender should wait in the Screener (the demo's version of MailboxDO.shouldScreen). */
	private isUnknownSender(sender: string, exceptId: string): boolean {
		const own = [this.address, ...this.aliases].map(normalizeAddress);
		if (own.includes(sender)) return false;
		if (this.savedContacts.some((c) => c.emails.includes(sender))) return false;
		if ((this.contacts.get(sender)?.sent ?? 0) > 0) return false;
		if (this.screenerSenders.has(sender)) return false;
		for (const m of this.messages.values()) {
			if (m.id !== exceptId && normalizeAddress(m.from.address) === sender && !m.labels.has("SCREENER")) return false;
		}
		return true;
	}

	listContacts(query: string, limit: number): Contact[] {
		const q = query.trim().toLowerCase();
		const matches = (name: string, address: string) =>
			!q || address.startsWith(q) || address.includes(`@${q}`) || name.toLowerCase().startsWith(q) || name.toLowerCase().includes(` ${q}`);
		const saved = this.savedContacts.flatMap((c) => c.emails.filter((e) => matches(c.name, e)).map((address) => ({ name: c.name, address })));
		const savedSet = new Set(this.savedContacts.flatMap((c) => c.emails));
		const others = [...this.contacts.values()]
			.filter((c) => !savedSet.has(c.address) && matches(c.name, c.address))
			.sort((a, b) => b.sent - a.sent || b.received - a.received || b.last - a.last)
			.map(({ name, address }) => ({ name, address }));
		return [...saved, ...others].slice(0, limit);
	}

	// ---- Address book (same rules as workers/mailbox/address-book.ts) -----------------

	listSavedContacts(): SavedContact[] {
		return [...this.savedContacts].sort((a, b) => (!a.name ? 1 : 0) - (!b.name ? 1 : 0) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
	}

	listOtherContacts(): OtherContact[] {
		const saved = new Set(this.savedContacts.flatMap((c) => c.emails));
		return [...this.contacts.values()]
			.filter((c) => !saved.has(c.address))
			.sort((a, b) => b.last - a.last)
			.map((c) => ({ name: c.name, address: c.address, sentCount: c.sent, receivedCount: c.received, lastContacted: c.last }));
	}

	saveContact(id: string | null, input: SavedContactInput): SavedContact {
		const emails = [...new Set(input.emails.map(normalizeAddress).filter(Boolean))];
		const bad = emails.find((e) => !isValidAddress(e));
		if (bad) throw new HttpError(400, `"${bad}" isn't a valid email address`);
		if (!input.name.trim() && !emails.length) throw new HttpError(400, "Give the contact a name or an email address");
		const taken = this.savedContacts.find((c) => c.id !== id && c.emails.some((e) => emails.includes(e)));
		if (taken) {
			const address = taken.emails.find((e) => emails.includes(e))!;
			throw new HttpError(409, `${address} is already saved${taken.name ? ` as ${taken.name}` : ""}`);
		}
		const now = Date.now();
		const fields = {
			name: input.name.trim(),
			emails: emails.slice(0, ADDRESS_BOOK_LIMITS.emailsPerContact),
			phone: (input.phone ?? "").trim(),
			company: (input.company ?? "").trim(),
			notes: (input.notes ?? "").trim(),
		};
		if (id) {
			const existing = this.savedContacts.find((c) => c.id === id);
			if (!existing) throw new HttpError(404, "Contact not found");
			Object.assign(existing, fields, { updatedAt: now });
			return existing;
		}
		const contact: SavedContact = { id: crypto.randomUUID(), ...fields, createdAt: now, updatedAt: now };
		this.savedContacts.push(contact);
		return contact;
	}

	deleteContacts(ids: string[]): { deleted: number } {
		const before = this.savedContacts.length;
		this.savedContacts = this.savedContacts.filter((c) => !ids.includes(c.id));
		if (before === this.savedContacts.length) throw new HttpError(404, "Contact not found");
		return { deleted: before - this.savedContacts.length };
	}

	// ---- Contact groups (same rules as workers/mailbox/contact-groups.ts) --------------

	listContactGroups(query = "", limit: number = ADDRESS_BOOK_LIMITS.groups): ContactGroupSummary[] {
		const q = query.trim().toLowerCase();
		return this.groups
			.filter(
				(g) =>
					!q ||
					g.name.toLowerCase().includes(q) ||
					g.members.some((m) => m.address.includes(q) || m.name.toLowerCase().includes(q)),
			)
			.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
			.slice(0, limit)
			.map((g) => ({ id: g.id, name: g.name, memberCount: g.members.length, createdAt: g.createdAt, updatedAt: g.updatedAt }));
	}

	getContactGroup(id: string): ContactGroup | null {
		return this.groups.find((g) => g.id === id) ?? null;
	}

	saveContactGroup(id: string | null, input: ContactGroupInput): ContactGroup {
		const name = input.name.trim().slice(0, ADDRESS_BOOK_LIMITS.groupName);
		if (!name) throw new HttpError(400, "Give the group a name");
		const members: ContactGroup["members"] = [];
		const seen = new Set<string>();
		for (const member of input.members) {
			const address = normalizeAddress(member.address ?? "");
			if (!address) continue;
			if (!isValidAddress(address)) throw new HttpError(400, `"${address}" isn't a valid email address`);
			if (seen.has(address)) continue;
			seen.add(address);
			members.push({ address, name: (member.name ?? "").trim().slice(0, ADDRESS_BOOK_LIMITS.groupMemberName) });
		}
		if (!members.length) throw new HttpError(400, "Add at least one member");
		if (members.length > ADDRESS_BOOK_LIMITS.membersPerGroup) {
			throw new HttpError(400, `A group can have at most ${ADDRESS_BOOK_LIMITS.membersPerGroup} members`);
		}
		if (this.groups.some((g) => g.id !== id && g.name.toLowerCase() === name.toLowerCase())) {
			throw new HttpError(409, `A group named "${name}" already exists`);
		}
		const now = Date.now();
		if (id) {
			const existing = this.groups.find((g) => g.id === id);
			if (!existing) throw new HttpError(404, "Group not found");
			Object.assign(existing, { name, members, updatedAt: now });
			return existing;
		}
		if (this.groups.length >= ADDRESS_BOOK_LIMITS.groups) throw new HttpError(400, `At most ${ADDRESS_BOOK_LIMITS.groups} groups`);
		const group: ContactGroup = { id: crypto.randomUUID(), name, members, createdAt: now, updatedAt: now };
		this.groups.push(group);
		return group;
	}

	deleteContactGroup(id: string): { deleted: number } {
		const before = this.groups.length;
		this.groups = this.groups.filter((g) => g.id !== id);
		if (before === this.groups.length) throw new HttpError(404, "Group not found");
		return { deleted: before - this.groups.length };
	}

	contactGroupNames(): Map<string, string[]> {
		const map = new Map<string, string[]>();
		for (const group of this.groups) {
			for (const member of group.members) {
				const list = map.get(member.address) ?? [];
				if (!list.includes(group.name)) list.push(group.name);
				map.set(member.address, list);
			}
		}
		return map;
	}

	importContacts(cards: VCardContact[]): ImportContactsResult {
		const result: ImportContactsResult = { added: 0, updated: 0, skipped: 0, groupsAdded: 0 };
		for (const card of cards) {
			const emails = card.emails.map(normalizeAddress).filter(isValidAddress);
			if (!emails.length) {
				result.skipped++;
				continue;
			}
			const existing = this.savedContacts.find((c) => c.emails.some((e) => emails.includes(e)));
			if (!existing) {
				this.saveContact(null, { ...card, emails });
				result.added++;
				continue;
			}
			const free = emails.filter((e) => !existing.emails.includes(e) && !this.savedContacts.some((c) => c.emails.includes(e)));
			const before = JSON.stringify(existing);
			Object.assign(existing, {
				name: existing.name || card.name,
				emails: [...existing.emails, ...free],
				phone: existing.phone || card.phone,
				company: existing.company || card.company,
				notes: existing.notes || card.notes,
			});
			if (JSON.stringify(existing) !== before) result.updated++;
		}
		for (const card of cards) {
			const emails = [...new Set(card.emails.map(normalizeAddress).filter(isValidAddress))];
			if (!emails.length || !card.groups?.length) continue;
			for (const raw of card.groups) {
				const name = raw.trim().slice(0, ADDRESS_BOOK_LIMITS.groupName);
				if (!name) continue;
				const existing = this.groups.find((g) => g.name.toLowerCase() === name.toLowerCase());
				const known = new Set((existing?.members ?? []).map((m) => m.address));
				const members = [...(existing?.members ?? []), ...emails.filter((e) => !known.has(e)).map((address) => ({ name: card.name, address }))];
				try {
					if (existing) this.saveContactGroup(existing.id, { name: existing.name, members });
					else {
						this.saveContactGroup(null, { name, members });
						result.groupsAdded++;
					}
				} catch {
					// A duplicate or over-limit category doesn't fail the contact import.
				}
			}
		}
		return result;
	}

	// ---- Filters ---------------------------------------------------------------------------

	previewFilter(query: string): FilterPreview {
		if (!parseSearch(query).length) throw new HttpError(400, "A filter needs search criteria");
		const groups = parseSearch(query);
		const subjects = new Map<string, string>();
		for (const m of this.messages.values()) {
			if (["TRASH", "SPAM", "DRAFT", "OUTBOX"].some((l) => m.labels.has(l))) continue;
			if (!subjects.has(m.threadId) && this.matches(m, groups, new Date().getTimezoneOffset())) subjects.set(m.threadId, m.subject);
			if (subjects.size > 500) break;
		}
		const list = [...subjects.values()];
		return { conversations: Math.min(list.length, 500), truncated: list.length > 500, subjects: list.slice(0, 3) };
	}

	createFilter(query: string, actions: FilterActions, applyToExisting: boolean): { filter: MailFilter; applied: number } {
		if (!parseSearch(query).length) throw new HttpError(400, "A filter needs search criteria");
		if (!Object.values(actions).some((v) => v === true || (typeof v === "string" && v.length > 0))) throw new HttpError(400, "Choose at least one action");
		const filter: MailFilter = {
			id: uid(),
			query: query.trim(),
			actions,
			enabled: true,
			position: this.filters.length,
			createdAt: Date.now(),
		};
		this.filters.push(filter);
		let applied = 0;
		if (applyToExisting) {
			const groups = parseSearch(filter.query);
			const threadIds = new Set<string>();
			for (const m of this.messages.values()) {
				if (["TRASH", "SPAM", "DRAFT", "OUTBOX"].some((l) => m.labels.has(l))) continue;
				if (this.matches(m, groups, new Date().getTimezoneOffset())) threadIds.add(m.threadId);
			}
			const { add, remove } = filterDelta(actions);
			const changed = new Set(threadIds.size ? this.modifyThreads([...threadIds], add, remove).threadIds : []);
			if (actions.assignTo) {
				for (const id of threadIds) {
					const thread = this.threads.get(id);
					if (thread && !thread.assignedTo) {
						thread.assignedTo = actions.assignTo;
						changed.add(id);
					}
				}
			}
			applied = changed.size;
		}
		return { filter, applied };
	}

	updateFilter(id: string, patch: { query?: string; actions?: FilterActions; enabled?: boolean }): MailFilter {
		const filter = this.filters.find((f) => f.id === id);
		if (!filter) throw new HttpError(404, "Filter not found");
		const query = patch.query ?? filter.query;
		const actions = patch.actions ?? filter.actions;
		if (!parseSearch(query).length) throw new HttpError(400, "A filter needs search criteria");
		if (!Object.values(actions).some((v) => v === true || (typeof v === "string" && v.length > 0))) throw new HttpError(400, "Choose at least one action");
		filter.query = query.trim();
		filter.actions = actions;
		if (patch.enabled !== undefined) filter.enabled = patch.enabled;
		return filter;
	}

	reorderFilters(ids: string[]): MailFilter[] {
		if (ids.length !== this.filters.length || new Set(ids).size !== ids.length || ids.some((id) => !this.filters.some((f) => f.id === id))) {
			throw new HttpError(400, "The filter list changed; reload it and try again");
		}
		this.filters = ids.map((id, position) => ({ ...this.filters.find((f) => f.id === id)!, position }));
		return this.filters;
	}

	deleteFilter(id: string) {
		const before = this.filters.length;
		this.filters = this.filters.filter((f) => f.id !== id);
		if (this.filters.length === before) throw new HttpError(404, "Filter not found");
	}

	// ---- Drafts ---------------------------------------------------------------------------

	/** Validates a From address against this mailbox's own address and aliases. */
	private assertFrom(raw: string): string {
		const address = normalizeAddress(raw);
		if (address !== this.address && !this.aliases.includes(address)) {
			throw new HttpError(400, "A message can only be sent from this mailbox's own address or one of its aliases");
		}
		return address;
	}

	private nameFor(address: string): string {
		return this.aliasNames[address] || this.displayName;
	}

	createDraft(request: CreateDraftRequest): DraftDetail {
		const parent = request.parent ? this.messages.get(request.parent.messageId) : undefined;
		if (request.parent && !parent) throw new HttpError(404, "The message you're replying to no longer exists");
		const threadId = parent?.threadId ?? this.newThread();
		const now = Date.now();
		const html = request.html ?? "";
		const id = uid();
		// A reply goes from the address it was delivered to when that is an alias.
		const replyFrom = parent?.deliveredTo && this.aliases.includes(parent.deliveredTo) ? parent.deliveredTo : this.address;
		const configuredFrom =
			this.settings.defaultFrom && (this.settings.defaultFrom === this.address || this.aliases.includes(this.settings.defaultFrom))
				? this.settings.defaultFrom
				: this.address;
		const from = this.assertFrom(request.from ?? (request.parent?.kind === "reply" ? replyFrom : configuredFrom));
		this.messages.set(id, {
			id,
			threadId,
			messageId: null,
			from: { name: this.nameFor(from), address: from },
			to: request.to ?? [],
			cc: request.cc ?? [],
			bcc: request.bcc ?? [],
			subject: (request.subject ?? "").replace(/[\r\n]+/g, " ").slice(0, SEND_LIMITS.subjectChars),
			text: htmlToText(html),
			html,
			sentAt: now,
			receivedAt: now,
			deliveredTo: null,
			labels: new Set(["DRAFT"]),
			attachments: request.parent?.kind === "forward" && parent ? parent.attachments.map((a) => ({ ...a, id: uid() })) : [],
			authResults: null,
			hasRaw: false,
			sendAt: null,
			sendError: null,
			version: 0,
		});
		this.changed([threadId]);
		return this.getDraft(id)!;
	}

	newThread(): string {
		const id = `thr-${uid().slice(0, 12)}`;
		this.threads.set(id, { id, bumpedAt: 0, snoozedUntil: null, assignedTo: null, notes: [] });
		return id;
	}

	getDraft(id: string): DraftDetail | null {
		const m = this.messages.get(id);
		if (!m || !(m.labels.has("DRAFT") || m.labels.has("OUTBOX"))) return null;
		const sendAt = m.labels.has("OUTBOX") ? m.sendAt : null;
		return {
			id: m.id,
			threadId: m.threadId,
			to: m.to,
			cc: m.cc,
			bcc: m.bcc,
			subject: m.subject,
			html: m.html ?? "",
			from: m.from.address,
			trackOpens: false,
			attachments: m.attachments.map(({ dataUrl: _, ...a }) => a),
			sendAt,
			scheduled: sendAt !== null && sendAt > Date.now() + SCHEDULE_MARGIN_MS,
			sendError: m.sendError,
			version: m.version,
			updatedAt: m.receivedAt,
		};
	}

	private draft(id: string): StoredMessage {
		const m = this.messages.get(id);
		if (!m) throw new HttpError(404, "Draft not found");
		if (!m.labels.has("DRAFT")) throw new HttpError(409, "This message has already been sent");
		return m;
	}

	updateDraft(id: string, fields: DraftFields, expectedVersion?: number): DraftDetail {
		const m = this.draft(id);
		if (expectedVersion !== undefined && expectedVersion !== m.version) {
			throw new HttpError(409, "This draft changed in another window. Reopen it before saving.");
		}
		const now = Date.now();
		Object.assign(m, {
			version: m.version + 1,
			to: fields.to,
			cc: fields.cc,
			bcc: fields.bcc,
			subject: fields.subject.replace(/[\r\n]+/g, " "),
			html: fields.html,
			text: htmlToText(fields.html),
			from: fields.from === undefined ? m.from : { name: this.nameFor(this.assertFrom(fields.from)), address: this.assertFrom(fields.from) },
			sentAt: now,
			receivedAt: now,
			sendError: null,
		});
		this.changed([m.threadId]);
		return this.getDraft(id)!;
	}

	discardDraft(id: string) {
		const m = this.draft(id);
		this.messages.delete(id);
		this.deliveryEvents.delete(id);
		if (!this.messagesOf(m.threadId).length) this.threads.delete(m.threadId);
		this.changed([m.threadId]);
	}

	addDraftAttachment(id: string, file: { filename: string; mimeType: string; dataUrl: string }): AttachmentInfo {
		const m = this.draft(id);
		const a: StoredAttachment = { id: uid(), filename: file.filename, mimeType: file.mimeType, size: dataUrlSize(file.dataUrl), contentId: null, disposition: "attachment", dataUrl: file.dataUrl };
		if (m.attachments.length >= SEND_LIMITS.attachments) throw new HttpError(400, `At most ${SEND_LIMITS.attachments} attachments`);
		m.attachments.push(a);
		this.changed([m.threadId]);
		const { dataUrl: _, ...info } = a;
		return info;
	}

	removeDraftAttachment(id: string, attachmentId: string) {
		const m = this.draft(id);
		const before = m.attachments.length;
		m.attachments = m.attachments.filter((a) => a.id !== attachmentId);
		if (m.attachments.length === before) throw new HttpError(404, "Attachment not found");
		this.changed([m.threadId]);
	}

	sendDraft(id: string, at?: number): SendResult {
		const m = this.draft(id);
		// The alias a draft sends from may have been removed since it was saved.
		this.assertFrom(m.from.address);
		const recipients = [...m.to, ...m.cc, ...m.bcc];
		if (!recipients.length) throw new HttpError(400, "Add at least one recipient");
		if (recipients.length > SEND_LIMITS.recipients) throw new HttpError(400, `At most ${SEND_LIMITS.recipients} recipients per message`);
		if (at !== undefined) {
			if (at <= Date.now()) throw new HttpError(400, "Pick a time in the future");
			if (at > Date.now() + MAX_SCHEDULE_MS) throw new HttpError(400, "Messages can be scheduled at most a year ahead");
		}
		const delay = at === undefined ? this.settings.undoSendSeconds * 1000 : at - Date.now();
		m.labels.delete("DRAFT");
		m.labels.add("OUTBOX");
		m.sendAt = at ?? Date.now() + delay;
		m.sendError = null;
		this.recordDelivery({ messageId: id, type: "queued", source: "send", occurredAt: Date.now() });
		this.changed([m.threadId]);
		if (at === undefined && delay === 0) return this.deliver(id);
		// setTimeout's delay is a signed 32-bit int: re-arm for dates more than ~24 days out.
		const arm = () => {
			const wait = (m.sendAt ?? 0) - Date.now();
			if (wait <= 0) this.deliver(id);
			else this.sendTimers.set(id, setTimeout(arm, Math.min(wait, 2_000_000_000)));
		};
		arm();
		return { status: at === undefined ? "queued" : "scheduled", draftId: id, threadId: m.threadId, sendAt: m.sendAt, tracking: "off" };
	}

	cancelSend(id: string): DraftDetail {
		const m = this.messages.get(id);
		if (!m) throw new HttpError(404, "Message not found");
		if (m.labels.has("DRAFT")) return this.getDraft(id)!;
		if (!m.labels.has("OUTBOX")) throw new HttpError(409, "Too late: the message has been sent");
		clearTimeout(this.sendTimers.get(id));
		this.sendTimers.delete(id);
		m.labels.delete("OUTBOX");
		m.labels.add("DRAFT");
		m.sendAt = null;
		this.changed([m.threadId]);
		return this.getDraft(id)!;
	}

	private deliver(id: string): SendResult {
		this.sendTimers.delete(id);
		const m = this.messages.get(id);
		if (!m?.labels.has("OUTBOX")) throw new HttpError(404, "Nothing to send");
		const now = Date.now();
		m.labels.delete("OUTBOX");
		m.labels.add("SENT");
		const fromAddress = normalizeAddress(m.from.address);
		const identity = this.aliases.includes(fromAddress) ? this.settings.aliasIdentities[fromAddress] : undefined;
		const replyTo = identity?.replyTo ? [{ name: "", address: normalizeAddress(identity.replyTo) }] : [];
		Object.assign(m, { messageId: `${uid()}@${this.address.split("@")[1]}`, sentAt: now, receivedAt: now, sendAt: null, replyTo });
		this.recordDelivery({ messageId: id, type: "sent", source: "send", metadata: { messageId: m.messageId } });
		// A believable follow-up: most mail is accepted a moment later. Clicks need a
		// server to redirect through, so the demo doesn't record new ones.
		setTimeout(() => {
			if (this.messages.has(id) && m.labels.has("SENT")) this.recordDelivery({ messageId: id, type: "delivered", source: "provider" });
		}, 2500);
		this.recordContacts([...m.to, ...m.cc, ...m.bcc], "sent", now);
		this.changed([m.threadId]);
		this.onSent?.(m);
		return { status: "sent", draftId: id, threadId: m.threadId, sendAt: now, tracking: "off" };
	}

	// ---- Mail merge --------------------------------------------------------------------

	createMailMerge(request: CreateMailMergeRequest): MailMerge {
		const subject = request.subject.replace(/[\r\n]+/g, " ").trim();
		if (!subject) throw new HttpError(400, "Add a subject for the merge");
		if (!request.html.trim()) throw new HttpError(400, "Add a message body");
		const seen = new Set<string>();
		const recipients: MailMerge["recipients"] = [];
		for (const person of request.recipients) {
			const address = normalizeAddress(person.address ?? "");
			if (!address) continue;
			if (!isValidAddress(address)) throw new HttpError(400, `"${address}" isn't a valid email address`);
			if (seen.has(address)) continue;
			seen.add(address);
			recipients.push({ name: (person.name ?? "").trim(), address, status: "pending", error: null });
		}
		if (!recipients.length) throw new HttpError(400, "Add at least one recipient");
		if (recipients.length > 500) throw new HttpError(400, "A mail merge can have at most 500 recipients");
		const from = this.assertFrom(request.from ?? this.address);
		const companyFor = (address: string) => this.savedContacts.find((c) => c.emails.includes(address))?.company ?? "";
		const now = Date.now();
		for (const recipient of recipients) {
			const person = { name: recipient.name, address: recipient.address, company: companyFor(recipient.address) };
			const draft = this.createDraft({
				to: [{ name: recipient.name, address: recipient.address }],
				subject: renderMergeTemplate(subject, person),
				html: renderMergeHtml(request.html, person),
				from,
			});
			// The demo has no alarm; one turn of the timer stands in for a paced batch.
			this.sendDraft(draft.id, Date.now() + 1);
			recipient.status = "sent";
		}
		const merge: MailMerge = {
			id: `merge-${uid().slice(0, 8)}`,
			subject,
			total: recipients.length,
			sent: recipients.length,
			pending: 0,
			sending: 0,
			failed: 0,
			cancelled: 0,
			createdAt: now,
			cancelledAt: null,
			status: "done",
			recipients,
		};
		this.mailMerges.unshift(merge);
		return merge;
	}

	listMailMerges(): MailMergeSummary[] {
		return this.mailMerges.map((merge) => ({
			id: merge.id,
			subject: merge.subject,
			total: merge.total,
			sent: merge.sent,
			pending: merge.pending,
			sending: merge.sending,
			failed: merge.failed,
			cancelled: merge.cancelled,
			createdAt: merge.createdAt,
			cancelledAt: merge.cancelledAt,
			status: merge.status,
		}));
	}

	getMailMerge(id: string): MailMerge | null {
		return this.mailMerges.find((merge) => merge.id === id) ?? null;
	}

	cancelMailMerge(id: string): MailMerge {
		const merge = this.mailMerges.find((item) => item.id === id);
		if (!merge) throw new HttpError(404, "Mail merge not found");
		if (merge.cancelledAt) return merge;
		for (const recipient of merge.recipients) if (recipient.status !== "sent") recipient.status = "cancelled";
		merge.cancelledAt = Date.now();
		merge.status = "cancelled";
		merge.cancelled = merge.recipients.filter((r) => r.status === "cancelled").length;
		merge.pending = 0;
		merge.sending = 0;
		return merge;
	}

	// ---- Agent send approvals ----------------------------------------------------------------

	private approvalSummary(a: StoredApproval): ApprovalSummary | null {
		const m = this.messages.get(a.draftId);
		if (!m) return null;
		return {
			id: a.id,
			draftId: a.draftId,
			threadId: m.threadId,
			status: a.status,
			to: m.to,
			cc: m.cc,
			bcc: m.bcc,
			subject: m.subject,
			snippet: makeSnippet(m.text, m.html),
			attachmentCount: m.attachments.filter((x) => x.disposition === "attachment").length,
			requestedBy: a.requestedBy,
			requestedByToken: a.requestedByToken,
			createdAt: a.createdAt,
			decidedBy: a.decidedBy,
			decidedAt: a.decidedAt,
			error: a.error,
		};
	}

	private approvalBinding(draftId: string): string {
		const m = this.messages.get(draftId);
		if (!m) return "";
		return JSON.stringify([
			m.from.address,
			m.to,
			m.cc,
			m.bcc,
			m.subject,
			m.html ?? "",
			m.attachments.map((a) => a.id),
		]);
	}

	private approvalDetail(a: StoredApproval): ApprovalDetail | null {
		const summary = this.approvalSummary(a);
		const m = this.messages.get(a.draftId);
		if (!summary || !m) return null;
		return {
			...summary,
			html: m.html ?? "",
			trackOpens: false,
			attachments: m.attachments.map(({ dataUrl: _, ...x }) => x),
			binding: a.binding ?? "",
		};
	}

	private expireApprovals() {
		for (const a of this.approvals) {
			if (a.status === "pending" && !this.messages.has(a.draftId)) {
				Object.assign(a, { status: "rejected", decidedAt: Date.now(), error: "The draft was deleted" });
			}
		}
	}

	listApprovals(status?: ApprovalStatus, limit = 50): ApprovalSummary[] {
		this.expireApprovals();
		return this.approvals
			.filter((a) => !status || a.status === status)
			.sort((a, b) => b.createdAt - a.createdAt)
			.slice(0, Math.max(1, Math.min(limit, 200)))
			.flatMap((a) => {
				const summary = this.approvalSummary(a);
				return summary ? [summary] : [];
			});
	}

	countPendingApprovals(): number {
		this.expireApprovals();
		return this.approvals.filter((a) => a.status === "pending").length;
	}

	getApproval(id: string): ApprovalDetail | null {
		this.expireApprovals();
		const a = this.approvals.find((x) => x.id === id);
		if (!a) return null;
		// A fresh preview becomes the content the decision must return.
		if (a.status === "pending" && this.messages.has(a.draftId)) {
			a.binding = this.approvalBinding(a.draftId);
		}
		return this.approvalDetail(a);
	}

	requestApproval(input: { draftId: string; requestedBy: string; requestedByToken: string | null }): ApprovalDetail {
		if (!this.messages.has(input.draftId) || !this.messages.get(input.draftId)!.labels.has("DRAFT")) {
			throw new HttpError(404, "Draft not found");
		}
		const existing = this.approvals.find((a) => a.draftId === input.draftId && a.status === "pending");
		if (existing) return this.approvalDetail(existing)!;
		const approval: StoredApproval = {
			id: uid(),
			draftId: input.draftId,
			status: "pending",
			requestedBy: input.requestedBy,
			requestedByToken: input.requestedByToken,
			createdAt: Date.now(),
			decidedBy: null,
			decidedAt: null,
			error: null,
			binding: this.approvalBinding(input.draftId),
		};
		this.approvals.push(approval);
		return this.approvalDetail(approval)!;
	}

	updateApprovalDraft(id: string, fields: Partial<DraftFields>, expectedBinding?: string): ApprovalDetail {
		const a = this.approvals.find((x) => x.id === id);
		if (!a) throw new HttpError(404, "Approval not found");
		if (a.status !== "pending") throw new HttpError(409, "This send was already decided");
		const current = this.getDraft(a.draftId);
		if (!current) {
			Object.assign(a, { status: "rejected", decidedAt: Date.now(), error: "The draft no longer exists" });
			throw new HttpError(409, "The draft no longer exists");
		}
		if (expectedBinding !== undefined && (!a.binding || expectedBinding !== a.binding)) {
			throw new HttpError(409, "This send changed since you reviewed it. Open it again before editing.");
		}
		this.updateDraft(a.draftId, {
			to: fields.to ?? current.to,
			cc: fields.cc ?? current.cc,
			bcc: fields.bcc ?? current.bcc,
			subject: fields.subject ?? current.subject,
			html: fields.html ?? current.html,
		});
		a.binding = this.approvalBinding(a.draftId);
		return this.approvalDetail(a)!;
	}

	approveApproval(id: string, decidedBy: string, expectedBinding?: string): SendResult {
		const a = this.approvals.find((x) => x.id === id);
		if (!a) throw new HttpError(404, "Approval not found");
		if (a.status !== "pending") throw new HttpError(409, "This send was already decided");
		if (!this.getDraft(a.draftId)) {
			Object.assign(a, { status: "rejected", decidedBy, decidedAt: Date.now(), error: "The draft no longer exists" });
			throw new HttpError(409, "The draft no longer exists");
		}
		const binding = this.approvalBinding(a.draftId);
		if (!expectedBinding || !a.binding || expectedBinding !== a.binding || binding !== a.binding) {
			throw new HttpError(409, "This send changed since you reviewed it. Open it again before approving.");
		}
		const result = this.sendDraft(a.draftId);
		Object.assign(a, { status: "sent", decidedBy, decidedAt: Date.now(), error: null });
		return result;
	}

	rejectApproval(id: string, decidedBy: string, note: string | null): void {
		const a = this.approvals.find((x) => x.id === id);
		if (!a) throw new HttpError(404, "Approval not found");
		if (a.status !== "pending") throw new HttpError(409, "This send was already decided");
		Object.assign(a, { status: "rejected", decidedBy, decidedAt: Date.now(), error: note });
		if (this.messages.get(a.draftId)?.labels.has("DRAFT")) this.discardDraft(a.draftId);
	}

	// ---- Snooze ------------------------------------------------------------------------------

	snoozeThreads(threadIds: string[], until: number): { threadIds: string[] } {
		if (until <= Date.now()) throw new HttpError(400, "Pick a time in the future");
		const ids = threadIds.filter((id) => this.threads.has(id));
		if (!ids.length) throw new HttpError(404, "Conversation not found");
		for (const id of ids) {
			this.threads.get(id)!.snoozedUntil = until;
			for (const m of this.messagesOf(id)) {
				m.labels.delete("INBOX");
				m.labels.add("SNOOZED");
			}
		}
		this.changed(ids);
		return { threadIds: ids };
	}

	unsnoozeThreads(threadIds: string[]): { threadIds: string[] } {
		const ids = this.cancelSnoozes(threadIds);
		for (const id of ids) this.returnToInbox(id, false);
		this.changed(ids);
		return { threadIds: ids };
	}

	private cancelSnoozes(threadIds: string[]): string[] {
		const ids = threadIds.filter((id) => this.threads.get(id)?.snoozedUntil != null);
		for (const id of ids) {
			this.threads.get(id)!.snoozedUntil = null;
			for (const m of this.messagesOf(id)) m.labels.delete("SNOOZED");
		}
		return ids;
	}

	private returnToInbox(threadId: string, asNew: boolean) {
		const real = this.messagesOf(threadId).filter((m) => !m.labels.has("DRAFT") && !m.labels.has("OUTBOX"));
		for (const m of real) m.labels.add("INBOX");
		if (asNew) {
			real.at(-1)?.labels.add("UNREAD");
			this.threads.get(threadId)!.bumpedAt = Date.now();
		}
	}

	/** Wakes snoozes that are due. Called on a timer. */
	tick() {
		const now = Date.now();
		const due = [...this.threads.values()].filter((t) => t.snoozedUntil !== null && t.snoozedUntil <= now).map((t) => t.id);
		const ids = this.cancelSnoozes(due);
		for (const id of ids) this.returnToInbox(id, true);
		this.changed(ids);
	}

	// ---- Importing mail (demo) ---------------------------------------------------------------

	/** Adds a message as if copied from another server: no filters, Screener, push or webhooks. */
	importDemoMessage(input: { from: EmailAddress; subject: string; text: string; at: number }): StoredMessage {
		const threadId = this.newThread();
		const m: StoredMessage = {
			id: `imp-${uid().slice(0, 12)}`,
			threadId,
			messageId: `<${uid()}@example.test>`,
			from: input.from,
			to: [this.me],
			cc: [],
			bcc: [],
			subject: input.subject,
			text: input.text,
			html: null,
			sentAt: input.at,
			receivedAt: input.at,
			deliveredTo: this.address,
			// Old mail is settled: it lands in the Inbox without an unread marker.
			labels: new Set(["INBOX"]),
			attachments: [],
			authResults: null,
			hasRaw: false,
			sendAt: null,
			sendError: null,
			version: 0,
		};
		this.messages.set(m.id, m);
		this.recordContacts([input.from], "received", input.at);
		this.changed([threadId]);
		return m;
	}

	// ---- Incoming mail -------------------------------------------------------------------------

	/** Delivers a message to this mailbox: threads it by subject, applies filters, notifies the UI. */
	receive(input: {
		from: EmailAddress;
		to: EmailAddress[];
		cc?: EmailAddress[];
		subject: string;
		text?: string;
		html?: string;
		attachments?: StoredAttachment[];
		/** The envelope recipient; defaults to the first To address. */
		deliveredTo?: string;
		/** Bulk, list, auto-reply or bounce mail: never held for screening. */
		automated?: boolean;
	}): StoredMessage {
		const now = Date.now();
		const subject = normalizeSubject(input.subject);
		const existing = [...this.threads.keys()]
			.map((id) => this.summary(id))
			.find((t) => t && normalizeSubject(t.subject) === subject && now - t.lastMessageAt < 30 * DAY_MS);
		const threadId = existing?.id ?? this.newThread();
		const m: StoredMessage = {
			id: uid(),
			threadId,
			messageId: `${uid()}@${input.from.address.split("@")[1]}`,
			from: input.from,
			to: input.to,
			cc: input.cc ?? [],
			bcc: [],
			subject: input.subject,
			text: input.text ?? (input.html ? htmlToText(input.html) : ""),
			html: input.html ?? null,
			sentAt: now,
			receivedAt: now,
			deliveredTo: normalizeAddress(input.deliveredTo ?? input.to[0]?.address ?? this.address),
			labels: new Set(["INBOX", "UNREAD"]),
			attachments: input.attachments ?? [],
			authResults: { spf: "pass", dkim: "pass", dmarc: "pass" },
			hasRaw: true,
			sendAt: null,
			sendError: null,
			version: 0,
		};
		this.messages.set(m.id, m);
		if (this.isBlocked(input.from.address)) {
			m.labels.delete("INBOX");
			m.labels.add("SPAM");
			m.spamSignals = { blocked: true, authentication: false, reasons: ["You blocked this sender"] };
		} else if (this.settings.screener && !input.automated && this.isUnknownSender(normalizeAddress(input.from.address), m.id)) {
			// First-contact mail waits in the Screener instead of the Inbox.
			m.labels.delete("INBOX");
			m.labels.add("SCREENER");
		}
		// A reply brings a snoozed or archived conversation back.
		this.cancelSnoozes([threadId]);
		for (const other of this.messagesOf(threadId))
			if (!other.labels.has("DRAFT") && !other.labels.has("OUTBOX") && !other.labels.has("SPAM") && !other.labels.has("SCREENER"))
				other.labels.add("INBOX");
		this.recordContacts([input.from], "received", now);
		for (const f of this.filters) {
			if (!f.enabled) continue;
			if (!this.matches(m, parseSearch(f.query), new Date().getTimezoneOffset())) continue;
			const { add, remove } = filterDelta(f.actions);
			for (const l of add) m.labels.add(l);
			for (const l of remove) m.labels.delete(l);
			const thread = this.threads.get(threadId);
			if (f.actions.assignTo && thread && !thread.assignedTo) thread.assignedTo = f.actions.assignTo;
		}
		// A muted conversation stays out of the Inbox.
		if (this.threadLabels(threadId).has("MUTED")) for (const other of this.messagesOf(threadId)) other.labels.delete("INBOX");
		this.changed([threadId]);
		return m;
	}
}

/** A small stable hash for the demo's deterministic auth variety. */
function demoHash(value: string): number {
	let hash = 0;
	for (const char of value) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
	return hash;
}

function filterDelta(a: FilterActions): { add: string[]; remove: string[] } {
	const add: string[] = [];
	const remove: string[] = [];
	if (a.archive) remove.push("INBOX");
	if (a.markRead) remove.push("UNREAD");
	if (a.star) add.push("STARRED");
	if (a.important) add.push("IMPORTANT");
	if (a.labelId) add.push(a.labelId);
	if (a.neverSpam) remove.push("SPAM");
	if (a.trash) {
		add.push("TRASH");
		if (!remove.includes("INBOX")) remove.push("INBOX");
	}
	return { add, remove };
}
