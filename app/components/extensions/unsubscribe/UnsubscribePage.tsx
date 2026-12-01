import { MailX } from "lucide-react";
import { useEffect } from "react";
import { Link } from "react-router";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { useUnsubscribe } from "~/lib/extensions";
import { SEARCH_SEGMENT } from "~/lib/folders";
import { formatListDate } from "~/lib/format";
import type { MailboxContext } from "~/lib/mailbox-context";

/** The sidebar page: who you've unsubscribed from, and a way back into their mail. */
export function UnsubscribePage({ mailbox }: MailboxContext) {
	const { data, isPending, isError } = useUnsubscribe();
	const history = data?.history ?? [];

	useEffect(() => {
		document.title = `Unsubscribe - ${mailbox.address} - Mail`;
	}, [mailbox.address]);

	return (
		<div className="flex h-full flex-col">
			<div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
				<h1 className="mr-auto text-lg font-medium">
					Unsubscribe {data && <span className="text-sm font-normal text-muted-foreground">({history.length})</span>}
				</h1>
			</div>

			<div className="min-h-0 flex-1 overflow-y-auto">
				{data && !data.enabled && (
					<p className="border-b bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
						Unsubscribe is off. Turn it on from the extensions menu to use it in conversations.
					</p>
				)}
				<p className="border-b px-4 py-2 text-xs text-muted-foreground">
					Open a conversation and choose Unsubscribe in its header. Where the sender supports it, one click is all it takes; otherwise the
					sender's page opens. Nothing is sent on your behalf here.
				</p>

				{isPending ? (
					<div className="flex flex-col gap-2 p-4">
						<Skeleton className="h-14 w-full rounded-xl" />
						<Skeleton className="h-14 w-full rounded-xl" />
					</div>
				) : isError ? (
					<p className="p-6 text-center text-sm text-destructive">Couldn't load your unsubscribes.</p>
				) : history.length === 0 ? (
					<div className="p-10 text-center">
						<MailX className="mx-auto mb-3 size-8 text-muted-foreground" aria-hidden />
						<p className="text-sm font-medium">Nothing unsubscribed yet</p>
						<p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
							When a newsletter offers to stop, the conversation's Unsubscribe button does it without a hunt through the footer.
						</p>
					</div>
				) : (
					<ul className="divide-y">
						{history.map((h) => (
							<li key={h.id} className="flex items-start gap-3 px-4 py-3 hover:bg-mail-hover/60">
								<span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300">
									<MailX className="size-4" aria-hidden />
								</span>
								<div className="min-w-0 flex-1">
									<p className="truncate text-sm font-medium">{h.name || h.address}</p>
									<p className="truncate text-xs text-muted-foreground">{h.address}</p>
									<p className="mt-1 text-[11px] text-muted-foreground">Unsubscribed {formatListDate(h.at)}</p>
								</div>
								<Button variant="ghost" size="sm" className="shrink-0 rounded-full" asChild>
									<Link to={`/mail/${mailbox.id}/${SEARCH_SEGMENT}?q=${encodeURIComponent(`from:${h.address}`)}`}>See mail</Link>
								</Button>
							</li>
						))}
					</ul>
				)}
			</div>
		</div>
	);
}
