import { ExternalLink, Loader2, MailX, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import { useOneClickUnsubscribe, useUnsubscribeInfo } from "~/lib/extensions";
import { useMailboxContext } from "~/lib/mailbox-context";
import type { ThreadPanelProps } from "../registry";

/**
 * "Unsubscribe" in a conversation's header. The server reads the newest received
 * message's own List-Unsubscribe headers; one-click posts to that link, and
 * anything else opens the sender's page or address.
 */
export function UnsubscribePanel({ mailboxId, threadId, onClose }: ThreadPanelProps) {
	const { readOnly } = useMailboxContext();
	const info = useUnsubscribeInfo(mailboxId, threadId);
	const oneClick = useOneClickUnsubscribe(mailboxId);
	const data = info.data;
	const name = data ? data.sender.name || data.sender.address : "";

	const unsubscribe = async () => {
		if (!data || readOnly) return;
		try {
			await oneClick.mutateAsync(data.messageId);
			toast(`Unsubscribed from ${name}.`);
			onClose();
		} catch (err) {
			toast.error((err as Error).message);
		}
	};

	return (
		<div
			className="mx-4 mb-4 rounded-2xl border border-rose-200 bg-rose-50/60 p-4 text-sm sm:ml-[72px] dark:border-rose-900 dark:bg-rose-950/30"
			role="group"
			aria-label="Unsubscribe"
			onKeyDown={(e) => {
				if (e.key === "Escape") {
					e.preventDefault();
					e.stopPropagation();
					onClose();
				}
			}}
		>
			<div className="mb-2 flex items-center gap-2 font-medium">
				<MailX className="size-4 text-rose-600 dark:text-rose-400" aria-hidden />
				<span className="flex-1">Unsubscribe</span>
				<button type="button" className="rounded-full p-0.5 hover:bg-foreground/10" onClick={onClose} aria-label="Close unsubscribe">
					<X className="size-3.5" />
				</button>
			</div>

			{info.isPending ? (
				<p className="flex items-center gap-2 text-muted-foreground">
					<Loader2 className="size-4 animate-spin" aria-hidden /> Looking for an unsubscribe link…
				</p>
			) : info.isError ? (
				<p className="text-muted-foreground">This conversation has no received message to check.</p>
			) : !data ? null : (
				<>
					<p className="text-muted-foreground">From {name}</p>

					{data.oneClick ? (
						readOnly ? (
							<p className="mt-3 text-muted-foreground">This mailbox is read-only for you, so you can't unsubscribe from here.</p>
						) : (
							<div className="mt-3 flex flex-wrap items-center gap-2">
								<Button size="sm" className="rounded-full" onClick={() => void unsubscribe()} disabled={oneClick.isPending}>
									{oneClick.isPending ? "Unsubscribing…" : "Unsubscribe"}
								</Button>
								<span className="text-xs text-muted-foreground">The sender said this one click is enough.</span>
							</div>
						)
					) : data.url ? (
						<div className="mt-3 flex flex-wrap items-center gap-2">
							<Button size="sm" variant="outline" className="rounded-full" asChild>
								<a href={data.url} target="_blank" rel="noopener noreferrer">
									Open unsubscribe page <ExternalLink aria-hidden />
								</a>
							</Button>
						</div>
					) : data.mailto ? (
						<p className="mt-3">
							Write to{" "}
							<a href={data.mailto} className="text-primary hover:underline">
								{data.mailto.replace(/^mailto:/i, "").split("?")[0]}
							</a>{" "}
							to unsubscribe.
						</p>
					) : (
						<p className="mt-3 text-muted-foreground">This message has no unsubscribe link. You can block the sender from the message menu instead.</p>
					)}

					{data.listId && <p className="mt-2 text-xs text-muted-foreground">Mailing list: {data.listId}</p>}
					{!data.oneClick && data.url && <p className="mt-2 text-xs text-muted-foreground">This sender has no one-click option, so the page opens in a new tab.</p>}
				</>
			)}
		</div>
	);
}
