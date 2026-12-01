import { toast } from "sonner";
import { apiFetch } from "~/lib/api";
import { onDraftSent, onDraftUnsent } from "../events";

/**
 * The reminder chosen in a composer before the message is sent. It lives outside
 * React because the panel can be closed (or the window) before the send, and is
 * keyed by the compose window so a choice can't leak into another message.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const pending = new Map<string, number>();

export function setPendingDays(composerId: string, days: number | null): void {
	if (days) pending.set(composerId, days);
	else pending.delete(composerId);
}

export function pendingDays(composerId: string): number | null {
	return pending.get(composerId) ?? null;
}

// The panel module is loaded whenever there is a choice to follow up on, so this
// subscription is in place before any message this composer sends.
onDraftSent(async (sent) => {
	const days = pending.get(sent.composerId);
	if (!days) return;
	pending.delete(sent.composerId);
	await apiFetch("/extensions/followups", {
		method: "POST",
		body: JSON.stringify({
			mailboxId: sent.mailboxId,
			threadId: sent.threadId,
			draftId: sent.draftId,
			dueAt: sent.sendAt + days * DAY_MS,
		}),
	}).catch((err: Error) => toast.error(`Couldn't set the follow-up: ${err.message}`));
});

// Undo sends the message back to Drafts; the reminder goes with it.
onDraftUnsent(async (unsent) => {
	await apiFetch(`/extensions/followups/draft/${encodeURIComponent(unsent.draftId)}`, { method: "DELETE" }).catch(() => {});
});
