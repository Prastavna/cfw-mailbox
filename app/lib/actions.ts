import { type InfiniteData, type QueryKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { toast } from "sonner";
import {
	ALL_MAIL,
	ASSIGNED_MAIL,
	invertChanges,
	type AssignThreadResult,
	type BlockedSender,
	type Label,
	type LabelInput,
	type MessageLabelChange,
	type ModifyResult,
	type ThreadDetail,
	type ThreadPage,
} from "../../shared/api";
import { parseSearch, searchesHiddenFolders } from "../../shared/search";
import { apiFetch, queryKeys } from "./api";

/**
 * Thread actions, Gmail style: each is a set of labels to add and remove.
 * The UI updates immediately (optimistically) and rolls back if the server
 * refuses. Undo replays the server's record of exactly what changed.
 */

export interface LabelDelta {
	add?: string[];
	remove?: string[];
}

export const Actions = {
	archive: { remove: ["INBOX"] },
	moveToInbox: { add: ["INBOX"], remove: ["TRASH", "SPAM"] },
	trash: { add: ["TRASH"], remove: ["INBOX", "SPAM"] },
	spam: { add: ["SPAM"], remove: ["INBOX"] },
	notSpam: { add: ["INBOX"], remove: ["SPAM"] },
	markRead: { remove: ["UNREAD"] },
	markUnread: { add: ["UNREAD"] },
	star: { add: ["STARRED"] },
	unstar: { remove: ["STARRED"] },
	important: { add: ["IMPORTANT"] },
	notImportant: { remove: ["IMPORTANT"] },
	mute: { add: ["MUTED"], remove: ["INBOX"] },
	unmute: { remove: ["MUTED"] },
} satisfies Record<string, LabelDelta>;

const HIDDEN: Record<string, string[]> = {
	TRASH: [],
	SCREENER: ["TRASH", "SPAM"],
	SPAM: ["TRASH", "SCREENER"],
};
const hiddenIn = (labelId: string) => HIDDEN[labelId] ?? ["TRASH", "SPAM", "SCREENER"];

/** The cross-mailbox list lives outside any mailbox prefix. */
const UNIFIED_KEY = ["unified"] as const;

/** Whether a thread with these labels appears in the given list. Mirrors MailboxDO.listThreads. */
export function belongsTo(listLabelId: string, labelIds: string[]): boolean {
	// Search results keep a thread after an action (the next refetch decides), unless it leaves for Trash/Spam.
	if (listLabelId.startsWith("search:")) {
		return searchesHiddenFolders(parseSearch(listLabelId.slice(7))) || belongsTo(ALL_MAIL, labelIds);
	}
	if (listLabelId === ALL_MAIL) return !labelIds.includes("TRASH") && !labelIds.includes("SPAM") && !labelIds.includes("SCREENER");
	// "Assigned to me" is a property of the conversation, not a label; label changes keep it there.
	if (listLabelId === ASSIGNED_MAIL) return !labelIds.includes("TRASH") && !labelIds.includes("SPAM") && !labelIds.includes("SCREENER");
	return labelIds.includes(listLabelId) && !hiddenIn(listLabelId).some((l) => labelIds.includes(l));
}

const applyDelta = (labelIds: string[], add: string[], remove: string[]) =>
	[...new Set([...labelIds, ...add])].filter((l) => !remove.includes(l)).sort();

interface ModifyOptions {
	/** Toast text, e.g. "Conversation archived". No toast when omitted. */
	message?: string;
	undoable?: boolean;
}

export function useMailActions(mailboxId: string) {
	const queryClient = useQueryClient();
	const prefix = useMemo(() => queryKeys.mailbox(mailboxId), [mailboxId]);

	const snapshot = useCallback(() => queryClient.getQueriesData({ queryKey: prefix }), [queryClient, prefix]);
	const restore = useCallback(
		(saved: [QueryKey, unknown][]) => saved.forEach(([key, data]) => queryClient.setQueryData(key, data)),
		[queryClient],
	);
	const resync = useCallback(() => {
		queryClient.invalidateQueries({ queryKey: prefix });
		// A label change here can also change the cross-mailbox lists.
		queryClient.invalidateQueries({ queryKey: UNIFIED_KEY });
	}, [queryClient, prefix]);

	/** Optimistically applies a label delta to cached lists and thread views. */
	const applyOptimistic = useCallback(
		(threadIds: string[], add: string[], remove: string[]) => {
			const ids = new Set(threadIds);
			for (const [key, data] of queryClient.getQueriesData<InfiniteData<ThreadPage>>({ queryKey: [...prefix, "threads"] })) {
				if (!data) continue;
				const listLabel = String(key[3]);
				queryClient.setQueryData<InfiniteData<ThreadPage>>(key, {
					...data,
					pages: data.pages.map((page) => ({
						...page,
						threads: page.threads.flatMap((t) => {
							if (!ids.has(t.id)) return [t];
							const labelIds = applyDelta(t.labelIds, add, remove);
							return belongsTo(listLabel, labelIds) ? [{ ...t, labelIds, unread: labelIds.includes("UNREAD") }] : [];
						}),
					})),
				});
			}
			for (const id of threadIds) {
				queryClient.setQueryData<ThreadDetail>(queryKeys.thread(mailboxId, id), (detail) => {
					if (!detail) return detail;
					const last = detail.messages.length - 1;
					const labelIds = applyDelta(detail.thread.labelIds, add, remove);
					return {
						thread: { ...detail.thread, labelIds, unread: labelIds.includes("UNREAD") },
						earlierCursor: detail.earlierCursor,
						notes: detail.notes,
						messages: detail.messages.map((m, i) => {
							const latestOnly = add.filter((l) => (l !== "STARRED" && l !== "UNREAD") || i === last);
							return { ...m, labelIds: applyDelta(m.labelIds, latestOnly, remove) };
						}),
					};
				});
			}
		},
		[queryClient, prefix, mailboxId],
	);

	const undo = useCallback(
		async (changes: MessageLabelChange[]) => {
			try {
				await apiFetch<ModifyResult>(`/mailboxes/${mailboxId}/messages/modify`, {
					method: "POST",
					body: JSON.stringify({ changes: invertChanges(changes) }),
				});
				toast("Action undone.");
			} catch (err) {
				toast.error(`Couldn't undo: ${(err as Error).message}`);
			} finally {
				resync();
			}
		},
		[mailboxId, resync],
	);

	const modify = useCallback(
		async (threadIds: string[], delta: LabelDelta, opts: ModifyOptions = {}): Promise<boolean> => {
			if (!threadIds.length) return false;
			const add = delta.add ?? [];
			const remove = delta.remove ?? [];
			await queryClient.cancelQueries({ queryKey: prefix });
			const saved = snapshot();
			applyOptimistic(threadIds, add, remove);
			try {
				const result = await apiFetch<ModifyResult>(`/mailboxes/${mailboxId}/threads/modify`, {
					method: "POST",
					body: JSON.stringify({ threadIds, addLabelIds: add, removeLabelIds: remove }),
				});
				if (opts.message) {
					toast(opts.message, {
						action:
							opts.undoable !== false && result.changes.length
								? { label: "Undo", onClick: () => undo(result.changes) }
								: undefined,
					});
				}
				return true;
			} catch (err) {
				restore(saved);
				toast.error(`Couldn't update: ${(err as Error).message}`);
				return false;
			} finally {
				queryClient.invalidateQueries({ queryKey: queryKeys.labels(mailboxId) });
				queryClient.invalidateQueries({ queryKey: [...prefix, "threads"], refetchType: "none" });
				queryClient.invalidateQueries({ queryKey: UNIFIED_KEY });
			}
		},
		[queryClient, prefix, snapshot, applyOptimistic, restore, undo, mailboxId],
	);

	/**
	 * The same label change for every conversation in a folder, used when a
	 * person selects more than the loaded page. When the server returns the
	 * per-message change record, Undo replays it exactly; without one the toast
	 * has no Undo action.
	 */
	const modifyAll = useCallback(
		async (labelId: string, delta: LabelDelta, opts: ModifyOptions = {}): Promise<boolean> => {
			const add = delta.add ?? [];
			const remove = delta.remove ?? [];
			try {
				const result = await apiFetch<ModifyResult>(`/mailboxes/${mailboxId}/threads/modify`, {
					method: "POST",
					body: JSON.stringify({ labelId, addLabelIds: add, removeLabelIds: remove }),
				});
				if (opts.message) {
					const changes = result.changes ?? [];
					toast(opts.message, {
						action:
							opts.undoable !== false && changes.length ? { label: "Undo", onClick: () => undo(changes) } : undefined,
					});
				}
				return true;
			} catch (err) {
				toast.error(`Couldn't update: ${(err as Error).message}`);
				return false;
			} finally {
				queryClient.invalidateQueries({ queryKey: queryKeys.labels(mailboxId) });
				queryClient.invalidateQueries({ queryKey: [...prefix, "threads"] });
				queryClient.invalidateQueries({ queryKey: UNIFIED_KEY });
			}
		},
		[queryClient, prefix, mailboxId, undo],
	);

	/** Per-message change, e.g. starring one message in a conversation. */
	const modifyMessage = useCallback(
		async (messageId: string, delta: LabelDelta) => {
			try {
				await apiFetch<ModifyResult>(`/mailboxes/${mailboxId}/messages/modify`, {
					method: "POST",
					body: JSON.stringify({ changes: [{ messageId, addLabelIds: delta.add ?? [], removeLabelIds: delta.remove ?? [] }] }),
				});
			} catch (err) {
				toast.error(`Couldn't update: ${(err as Error).message}`);
			} finally {
				resync();
			}
		},
		[mailboxId, resync],
	);

	const deleteForever = useCallback(
		async (threadIds: string[]) => {
			const saved = snapshot();
			for (const [key, data] of queryClient.getQueriesData<InfiniteData<ThreadPage>>({ queryKey: [...prefix, "threads"] })) {
				if (!data) continue;
				queryClient.setQueryData<InfiniteData<ThreadPage>>(key, {
					...data,
					pages: data.pages.map((p) => ({ ...p, threads: p.threads.filter((t) => !threadIds.includes(t.id)) })),
				});
			}
			try {
				const { threadIds: deleted } = await apiFetch<{ threadIds: string[] }>(`/mailboxes/${mailboxId}/threads/delete`, {
					method: "POST",
					body: JSON.stringify({ threadIds }),
				});
				toast(`${deleted.length} conversation${deleted.length === 1 ? "" : "s"} deleted forever.`);
				for (const id of deleted) queryClient.removeQueries({ queryKey: queryKeys.thread(mailboxId, id) });
			} catch (err) {
				restore(saved);
				toast.error(`Couldn't delete: ${(err as Error).message}`);
			} finally {
				queryClient.invalidateQueries({ queryKey: queryKeys.labels(mailboxId) });
			}
		},
		[snapshot, queryClient, prefix, mailboxId, restore],
	);

	/** Permanently deletes everything in Trash or Spam. */
	const emptyLabel = useCallback(
		async (labelId: "TRASH" | "SPAM") => {
			try {
				const { threadIds: deleted } = await apiFetch<{ threadIds: string[] }>(`/mailboxes/${mailboxId}/threads/delete`, {
					method: "POST",
					body: JSON.stringify({ labelId }),
				});
				toast(
					deleted.length === 0
						? `Nothing left in ${labelId === "TRASH" ? "Trash" : "Spam"}.`
						: `${deleted.length} conversation${deleted.length === 1 ? "" : "s"} deleted forever.`,
				);
				for (const id of deleted) queryClient.removeQueries({ queryKey: queryKeys.thread(mailboxId, id) });
			} catch (err) {
				toast.error(`Couldn't empty the folder: ${(err as Error).message}`);
			} finally {
				queryClient.invalidateQueries({ queryKey: queryKeys.labels(mailboxId) });
				queryClient.invalidateQueries({ queryKey: [...prefix, "threads"] });
			}
		},
		[queryClient, prefix, mailboxId],
	);

	// ---- Snooze ----------------------------------------------------------------

	const unsnooze = useCallback(
		async (threadIds: string[], undoing = false): Promise<boolean> => {
			try {
				await apiFetch(`/mailboxes/${mailboxId}/threads/unsnooze`, { method: "POST", body: JSON.stringify({ threadIds }) });
				toast(undoing ? "Action undone." : `${threadIds.length === 1 ? "Conversation" : `${threadIds.length} conversations`} unsnoozed.`);
				return true;
			} catch (err) {
				toast.error(`Couldn't unsnooze: ${(err as Error).message}`);
				return false;
			} finally {
				resync();
			}
		},
		[mailboxId, resync],
	);

	/** Snoozes conversations (optimistically out of the inbox), with an Undo that unsnoozes them. */
	const snooze = useCallback(
		async (threadIds: string[], until: number, label: string): Promise<boolean> => {
			if (!threadIds.length) return false;
			await queryClient.cancelQueries({ queryKey: prefix });
			const saved = snapshot();
			applyOptimistic(threadIds, ["SNOOZED"], ["INBOX"]);
			try {
				await apiFetch(`/mailboxes/${mailboxId}/threads/snooze`, { method: "POST", body: JSON.stringify({ threadIds, until }) });
				toast(`${threadIds.length === 1 ? "Conversation" : `${threadIds.length} conversations`} snoozed until ${label}.`, {
					action: { label: "Undo", onClick: () => void unsnooze(threadIds, true) },
				});
				return true;
			} catch (err) {
				restore(saved);
				toast.error(`Couldn't snooze: ${(err as Error).message}`);
				return false;
			} finally {
				resync();
			}
		},
		[queryClient, prefix, snapshot, applyOptimistic, restore, resync, unsnooze, mailboxId],
	);

	// ---- Spam ------------------------------------------------------------------

	/** Blocks an address or domain; mail from it is filed as Spam on arrival. */
	const blockSender = useCallback(
		async (value: string) =>
			apiFetch<BlockedSender>(`/mailboxes/${mailboxId}/blocked-senders`, {
				method: "POST",
				body: JSON.stringify({ value }),
			}),
		[mailboxId],
	);

	const unblockSender = useCallback(
		async (id: string) => {
			await apiFetch<void>(`/mailboxes/${mailboxId}/blocked-senders/${id}`, { method: "DELETE" });
			toast("Sender unblocked.");
		},
		[mailboxId],
	);

	// ---- Team triage -----------------------------------------------------------

	/** Gives one conversation to a member (or clears it), updating every cached list. */
	const assign = useCallback(
		async (threadId: string, to: string | null): Promise<boolean> => {
			const saved = snapshot();
			queryClient.setQueryData<ThreadDetail>(queryKeys.thread(mailboxId, threadId), (detail) =>
				detail ? { ...detail, thread: { ...detail.thread, assignedTo: to } } : detail,
			);
			for (const [key, data] of queryClient.getQueriesData<InfiniteData<ThreadPage>>({ queryKey: [...prefix, "threads"] })) {
				if (!data) continue;
				queryClient.setQueryData<InfiniteData<ThreadPage>>(key, {
					...data,
					pages: data.pages.map((page) => ({
						...page,
						threads: page.threads.map((thread) => (thread.id === threadId ? { ...thread, assignedTo: to } : thread)),
					})),
				});
			}
			try {
				await apiFetch<AssignThreadResult>(`/mailboxes/${mailboxId}/threads/${threadId}/assign`, {
					method: "POST",
					body: JSON.stringify({ to }),
				});
				toast(to ? `Assigned to ${to}.` : "Unassigned.");
				return true;
			} catch (err) {
				restore(saved);
				toast.error(`Couldn't assign: ${(err as Error).message}`);
				return false;
			} finally {
				// The "Assigned to me" list gains or loses a row, so refetch rather than patch.
				resync();
			}
		},
		[snapshot, queryClient, mailboxId, prefix, restore, resync],
	);

	// ---- Labels ----------------------------------------------------------------

	const createLabel = useCallback(
		async (input: LabelInput) => {
			const label = await apiFetch<Label>(`/mailboxes/${mailboxId}/labels`, { method: "POST", body: JSON.stringify(input) });
			await queryClient.invalidateQueries({ queryKey: queryKeys.labels(mailboxId) });
			return label;
		},
		[mailboxId, queryClient],
	);

	const updateLabel = useCallback(
		async (id: string, input: Partial<LabelInput>) => {
			await apiFetch(`/mailboxes/${mailboxId}/labels/${id}`, { method: "PATCH", body: JSON.stringify(input) });
			await queryClient.invalidateQueries({ queryKey: queryKeys.labels(mailboxId) });
		},
		[mailboxId, queryClient],
	);

	const deleteLabel = useCallback(
		async (id: string) => {
			await apiFetch(`/mailboxes/${mailboxId}/labels/${id}`, { method: "DELETE" });
			resync();
		},
		[mailboxId, resync],
	);

	return useMemo(
		() => ({
			modify,
			modifyAll,
			modifyMessage,
			deleteForever,
			emptyLabel,
			snooze,
			unsnooze,
			createLabel,
			updateLabel,
			deleteLabel,
			blockSender,
			unblockSender,
			assign,
		}),
		[
			modify,
			modifyAll,
			modifyMessage,
			deleteForever,
			emptyLabel,
			snooze,
			unsnooze,
			createLabel,
			updateLabel,
			deleteLabel,
			blockSender,
			unblockSender,
			assign,
		],
	);
}

export type MailActions = ReturnType<typeof useMailActions>;
