import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { create } from "zustand";
import type {
	AttachmentInfo,
	CreateDraftRequest,
	DraftDetail,
	DraftFields,
	MailboxSettings,
	UpdateDraftRequest,
	MessageDetail,
	SendResult,
} from "../../shared/api";
import { normalizeAddress } from "../../shared/address";
import { apiFetch, ApiRequestError, apiUrl, queryKeys } from "./api";
import {
	defaultFromAddress,
	initialBody,
	prefixSubject,
	quoteBlock,
	quoteDate,
	replyRecipients,
	signatureForAddress,
	textToHtml,
} from "./compose";
import { API_REDIRECT, handleExpiredSession, isSessionExpired, setUnsavedWorkCheck } from "./session";

/** What a new compose window starts with. */
export interface ComposeSeed {
	to: DraftFields["to"];
	cc: DraftFields["cc"];
	bcc: DraftFields["bcc"];
	subject: string;
	/** Editor content (what the user writes). */
	body: string;
	/** Quoted reply / forwarded message, appended below the body. */
	quote: string | null;
	/** The address to send from: the mailbox's own or one of its aliases. */
	from?: string;
	/** Signatures by address, so switching From in the window can follow. */
	signatures?: Record<string, string>;
	parent?: CreateDraftRequest["parent"];
	/** A forward's attachments, copied into the draft when it's first saved. */
	inheritedAttachments: AttachmentInfo[];
}

export interface ComposeWindow {
	key: string;
	mailboxId: string;
	/** Set once the draft exists on the server. */
	draftId: string | null;
	/** Present for new windows; windows reopening a saved draft load it instead. */
	seed: ComposeSeed | null;
	minimized: boolean;
	maximized: boolean;
	/** Shown in the title bar. */
	title: string;
}

/** Gmail stacks a few windows side by side; opening more closes the oldest (it has been saved). */
const MAX_WINDOWS = 3;

interface ComposeState {
	windows: ComposeWindow[];
	open: (w: Omit<ComposeWindow, "key" | "minimized" | "maximized">) => void;
	update: (key: string, patch: Partial<ComposeWindow>) => void;
	close: (key: string) => void;
}

export const useComposeStore = create<ComposeState>((set) => ({
	windows: [],
	open: (w) =>
		set((s) => {
			if (w.draftId) {
				const existing = s.windows.find((x) => x.draftId === w.draftId);
				if (existing) {
					return { windows: s.windows.map((x) => (x === existing ? { ...x, minimized: false } : x)) };
				}
			}
			const win: ComposeWindow = { ...w, key: crypto.randomUUID(), minimized: false, maximized: false };
			const others = s.windows.map((x) => ({ ...x, maximized: false }));
			return { windows: [...others, win].slice(-MAX_WINDOWS) };
		}),
	update: (key, patch) => set((s) => ({ windows: s.windows.map((w) => (w.key === key ? { ...w, ...patch } : w)) })),
	close: (key) => set((s) => ({ windows: s.windows.filter((w) => w.key !== key) })),
}));

// An open compose window may hold text that isn't saved yet: never reload under it.
setUnsavedWorkCheck(() => useComposeStore.getState().windows.length > 0);

// ---- Server calls ------------------------------------------------------------

export const settingsKey = (mailboxId: string) => [...queryKeys.mailbox(mailboxId), "settings"] as const;

export function useSettings(mailboxId: string) {
	return useQuery({
		queryKey: settingsKey(mailboxId),
		queryFn: () => apiFetch<MailboxSettings>(`/mailboxes/${mailboxId}/settings`),
		staleTime: 5 * 60_000,
	});
}

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export const draftsApi = {
	create: (mailboxId: string, body: CreateDraftRequest) =>
		apiFetch<DraftDetail>(`/mailboxes/${mailboxId}/drafts`, json("POST", body)),
	get: (mailboxId: string, id: string) => apiFetch<DraftDetail>(`/mailboxes/${mailboxId}/drafts/${id}`),
	update: (mailboxId: string, id: string, fields: UpdateDraftRequest) =>
		apiFetch<DraftDetail>(`/mailboxes/${mailboxId}/drafts/${id}`, json("PUT", fields)),
	discard: (mailboxId: string, id: string) => apiFetch<null>(`/mailboxes/${mailboxId}/drafts/${id}`, { method: "DELETE" }),
	send: (mailboxId: string, id: string, at?: number) =>
		apiFetch<SendResult>(`/mailboxes/${mailboxId}/drafts/${id}/send`, json("POST", at === undefined ? {} : { at })),
	cancelSend: (mailboxId: string, id: string) =>
		apiFetch<DraftDetail>(`/mailboxes/${mailboxId}/drafts/${id}/cancel-send`, json("POST", {})),
	removeAttachment: (mailboxId: string, id: string, attachmentId: string) =>
		apiFetch<null>(`/mailboxes/${mailboxId}/drafts/${id}/attachments/${attachmentId}`, { method: "DELETE" }),
	async upload(mailboxId: string, id: string, file: File): Promise<AttachmentInfo> {
		const res = await fetch(apiUrl(`/mailboxes/${mailboxId}/drafts/${id}/attachments?filename=${encodeURIComponent(file.name)}`), {
			method: "POST",
			headers: { "content-type": file.type || "application/octet-stream" },
			body: file,
			redirect: API_REDIRECT,
		});
		if (isSessionExpired(res)) throw new ApiRequestError(401, handleExpiredSession());
		if (!res.ok) {
			const body = (await res.json().catch(() => null)) as { error?: string } | null;
			throw new ApiRequestError(res.status, body?.error ?? res.statusText);
		}
		return res.json();
	},
};

// ---- Opening windows -----------------------------------------------------------

/** Sanitises a message body for quoting: no scripts, styles or unattached inline images. */
async function quotableHtml(message: MessageDetail, keepInlineImages: boolean): Promise<string> {
	if (!message.html) return textToHtml(message.text ?? "");
	const { default: DOMPurify } = await import("dompurify");
	const purify = DOMPurify(window);
	purify.addHook("afterSanitizeAttributes", (node) => {
		const el = node as Element;
		if (el.tagName === "IMG" && !keepInlineImages && (el.getAttribute("src") ?? "").toLowerCase().startsWith("cid:")) {
			el.remove();
		}
	});
	return purify.sanitize(message.html, {
		FORBID_TAGS: ["style", "form", "input", "button", "select", "textarea", "iframe", "object", "embed", "base", "meta", "link", "svg", "math"],
		ALLOW_DATA_ATTR: false,
	});
}

/** Opens compose windows for this mailbox: new message, reply, reply all, forward, or an existing draft. */
export function useComposer(mailbox: { id: string; address: string; aliases: string[] }) {
	const { data: settings } = useSettings(mailbox.id);
	const queryClient = useQueryClient();
	const open = useComposeStore((s) => s.open);

	return useMemo(() => {
		/** Settings may still be in flight when Compose is clicked; wait for them. */
		const loadSettings = async (): Promise<MailboxSettings | undefined> => {
			if (settings) return settings;
			try {
				return await queryClient.ensureQueryData({
					queryKey: settingsKey(mailbox.id),
					queryFn: () => apiFetch<MailboxSettings>(`/mailboxes/${mailbox.id}/settings`),
				});
			} catch {
				return undefined;
			}
		};
		const signaturesFor = (active: MailboxSettings | undefined) =>
			Object.fromEntries([mailbox.address, ...mailbox.aliases].map((address) => [address, signatureForAddress(active, address)]));
		const bodyFor = (active: MailboxSettings | undefined, from: string) => initialBody(signatureForAddress(active, from));
		const openNew = (active: MailboxSettings | undefined, seed: Partial<ComposeSeed>) => {
			const from = seed.from ?? defaultFromAddress(active, mailbox);
			open({
				mailboxId: mailbox.id,
				draftId: null,
				title: "New Message",
				seed: {
					to: [],
					cc: [],
					bcc: [],
					subject: "",
					body: bodyFor(active, from),
					quote: null,
					from,
					signatures: signaturesFor(active),
					inheritedAttachments: [],
					...seed,
				},
			});
		};
		return {
			compose(seed: Partial<ComposeSeed> = {}) {
				if (settings) return openNew(settings, seed);
				void loadSettings().then((active) => openNew(active, seed));
			},
			async reply(message: MessageDetail, all = false) {
				const active = await loadSettings();
				const { to, cc } = replyRecipients(message, mailbox.address, all);
				const quote = quoteBlock(message, await quotableHtml(message, false), "reply", quoteDate);
				const subject = prefixSubject(message.subject, "Re");
				// Reply from the address the message was sent to, when it is one of this mailbox's aliases.
				const delivered = message.deliveredTo ? normalizeAddress(message.deliveredTo) : null;
				const from = delivered && mailbox.aliases.includes(delivered) ? delivered : mailbox.address;
				open({
					mailboxId: mailbox.id,
					draftId: null,
					title: subject,
					seed: {
						to,
						cc,
						bcc: [],
						subject,
						body: bodyFor(active, from),
						quote,
						from,
						signatures: signaturesFor(active),
						parent: { messageId: message.id, kind: "reply" },
						inheritedAttachments: [],
					},
				});
			},
			async forward(message: MessageDetail) {
				const active = await loadSettings();
				const quote = quoteBlock(message, await quotableHtml(message, true), "forward", quoteDate);
				const subject = prefixSubject(message.subject, "Fwd");
				const from = defaultFromAddress(active, mailbox);
				open({
					mailboxId: mailbox.id,
					draftId: null,
					title: subject,
					seed: {
						to: [],
						cc: [],
						bcc: [],
						subject,
						body: bodyFor(active, from),
						quote,
						from,
						signatures: signaturesFor(active),
						parent: { messageId: message.id, kind: "forward" },
						inheritedAttachments: message.attachments,
					},
				});
			},
			openDraft(draftId: string, title = "Draft") {
				open({ mailboxId: mailbox.id, draftId, title, seed: null });
			},
		};
	}, [open, mailbox.id, mailbox.address, mailbox.aliases, settings, queryClient]);
}

export type Composer = ReturnType<typeof useComposer>;
