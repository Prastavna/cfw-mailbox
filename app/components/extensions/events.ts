/**
 * What the host tells extensions about sending. The composer doesn't know which
 * extensions listen: it announces a send, and whoever needs it reacts.
 *
 * A send is announced before the window closes, so panels can still see it; the
 * announcement is the one client-side hook an extension can't get from its routes.
 */

export interface DraftSentEvent {
	mailboxId: string;
	/** The compose window's key, so a panel's choice follows the window it was made in. */
	composerId: string;
	draftId: string;
	threadId: string;
	/** When the message actually goes out (ms since epoch); scheduled mail counts from then. */
	sendAt: number;
	scheduled: boolean;
}

export interface DraftUnsentEvent {
	mailboxId: string;
	draftId: string;
}

type SentListener = (event: DraftSentEvent) => void | Promise<void>;
type UnsentListener = (event: DraftUnsentEvent) => void | Promise<void>;

const sent = new Set<SentListener>();
const unsent = new Set<UnsentListener>();

export function onDraftSent(listener: SentListener): () => void {
	sent.add(listener);
	return () => sent.delete(listener);
}

export function onDraftUnsent(listener: UnsentListener): () => void {
	unsent.add(listener);
	return () => unsent.delete(listener);
}

/**
 * Resolves when every listener has had its go, so a message's side effects (like
 * a saved follow-up) exist by the time the composer closes. A listener that fails
 * reports for itself; it can't fail the send.
 */
export async function announceDraftSent(event: DraftSentEvent): Promise<void> {
	await Promise.all(
		[...sent].map(async (listener) => {
			try {
				await listener(event);
			} catch {
				// The message was sent; an extension's problem is not a send failure.
			}
		}),
	);
}

export async function announceDraftUnsent(event: DraftUnsentEvent): Promise<void> {
	await Promise.all(
		[...unsent].map(async (listener) => {
			try {
				await listener(event);
			} catch {
				// Nothing to do: the draft is back either way.
			}
		}),
	);
}
