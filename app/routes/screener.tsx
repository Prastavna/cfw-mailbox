import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Check, ChevronDown, Paperclip, ShieldQuestion } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import type { ScreenerAction, ScreenerActionResult, ScreenerSender, ThreadPage } from "../../shared/api";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { apiFetch, queryKeys } from "~/lib/api";
import { formatListDate } from "~/lib/format";
import { useMailboxContext } from "~/lib/mailbox-context";
import { cn } from "~/lib/utils";

const screenerKey = (mailboxId: string) => [...queryKeys.mailbox(mailboxId), "screener"] as const;
const senderKey = (mailboxId: string, sender: string) => [...screenerKey(mailboxId), sender] as const;

function initials(name: string, sender: string): string {
	const source = name.trim() || sender;
	return source
		.split(/[\s@._-]+/)
		.filter(Boolean)
		.slice(0, 2)
		.map((part) => part[0]?.toUpperCase() ?? "")
		.join("");
}

/** /mail/:mailboxId/screener: first-time senders waiting for Allow or Block. */
export default function ScreenerRoute() {
	const { mailbox, readOnly } = useMailboxContext();
	const queryClient = useQueryClient();
	const [openSender, setOpenSender] = useState<string | null>(null);

	const list = useQuery({
		queryKey: screenerKey(mailbox.id),
		queryFn: () => apiFetch<ScreenerSender[]>(`/mailboxes/${mailbox.id}/screener`),
	});
	const senders = list.data ?? [];

	const detail = useQuery({
		queryKey: senderKey(mailbox.id, openSender ?? "none"),
		enabled: openSender !== null,
		queryFn: () => apiFetch<ThreadPage>(`/mailboxes/${mailbox.id}/screener/${encodeURIComponent(openSender!)}`),
	});

	useEffect(() => {
		document.title = `Screener${senders.length ? ` (${senders.length})` : ""} - ${mailbox.address} - Mail`;
	}, [senders.length, mailbox.address]);

	const decide = useMutation({
		mutationFn: ({ sender, action }: { sender: string; action: ScreenerAction }) =>
			apiFetch<ScreenerActionResult>(`/mailboxes/${mailbox.id}/screener/${encodeURIComponent(sender)}`, {
				method: "POST",
				body: JSON.stringify({ action }),
			}),
		onSuccess: (result, { sender, action }) => {
			const n = result.moved;
			toast(
				action === "allow"
					? `${sender} allowed.${n ? ` ${n} message${n === 1 ? "" : "s"} moved to the Inbox.` : ""}`
					: `${sender} blocked.${n ? ` ${n} message${n === 1 ? "" : "s"} moved to Spam.` : ""}`,
			);
			if (openSender === sender) setOpenSender(null);
			void queryClient.invalidateQueries({ queryKey: queryKeys.mailbox(mailbox.id) });
		},
		onError: (err) => toast.error(`Couldn't update the sender: ${err.message}`),
	});

	return (
		<div className="flex h-full min-h-0 flex-col">
			<header className="flex items-start gap-3 border-b px-4 py-3">
				<ShieldQuestion className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
				<div>
					<h1 className="text-lg font-medium">Screener</h1>
					<p className="max-w-2xl text-xs text-muted-foreground">
						Mail from people you have never written to waits here instead of the Inbox. Allow sends it to the Inbox and
						lets later mail through; Block sends it to Spam and blocks the sender.
					</p>
				</div>
			</header>

			{list.isPending ? (
				<div className="grid gap-2 p-4" aria-busy aria-label="Loading the Screener">
					<Skeleton className="h-16 w-full" />
					<Skeleton className="h-16 w-full" />
					<Skeleton className="h-16 w-full" />
				</div>
			) : list.isError ? (
				<p className="p-6 text-sm text-destructive">Couldn't load the Screener: {list.error.message}</p>
			) : senders.length === 0 ? (
				<div className="flex flex-1 flex-col items-center justify-center gap-2 p-10 text-center">
					<ShieldQuestion className="size-8 text-muted-foreground" aria-hidden />
					<p className="text-sm font-medium">No first-time senders waiting</p>
					<p className="max-w-sm text-sm text-muted-foreground">
						When someone you have never written to emails this mailbox, they wait here for you to allow or block them.
						Turn it on under Settings → General.
					</p>
				</div>
			) : (
				<ul className="min-h-0 flex-1 overflow-y-auto" aria-label="Senders waiting in the Screener">
					{senders.map((entry) => {
						const open = openSender === entry.sender;
						const pending = decide.isPending && decide.variables?.sender === entry.sender;
						return (
							<li key={entry.sender} className="border-b">
								<div className="flex items-start gap-3 px-4 py-3">
									<span
										aria-hidden
										className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-mail-active text-xs font-semibold text-mail-active-foreground"
									>
										{initials(entry.name, entry.sender)}
									</span>
									<button
										type="button"
										onClick={() => setOpenSender(open ? null : entry.sender)}
										aria-expanded={open}
										className="min-w-0 flex-1 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
									>
										<span className="flex items-baseline gap-2">
											<span className="min-w-0 flex-1 truncate text-sm font-medium">{entry.name || entry.sender}</span>
											<span className="shrink-0 text-xs text-muted-foreground">{formatListDate(entry.latestAt)}</span>
										</span>
										{entry.name && <span className="block truncate text-xs text-muted-foreground">{entry.sender}</span>}
										<span className="mt-0.5 flex items-center gap-1.5 text-sm">
											<span className="min-w-0 flex-1 truncate">{entry.latestSubject || "(no subject)"}</span>
											{entry.hasAttachments && <Paperclip className="size-3.5 shrink-0 text-muted-foreground" aria-label="Has attachments" />}
											<span className="shrink-0 text-xs text-muted-foreground">
												{entry.count} message{entry.count === 1 ? "" : "s"}
											</span>
											<ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden />
										</span>
									</button>
									{!readOnly && (
										<div className="flex shrink-0 items-center gap-1">
											<Button
												size="sm"
												variant="outline"
												aria-label={`Allow ${entry.sender}`}
												disabled={pending}
												onClick={() => decide.mutate({ sender: entry.sender, action: "allow" })}
											>
												<Check aria-hidden /> Allow
											</Button>
											<Button
												size="sm"
												variant="ghost"
												aria-label={`Block ${entry.sender}`}
												disabled={pending}
												onClick={() => decide.mutate({ sender: entry.sender, action: "block" })}
											>
												<Ban aria-hidden /> Block
											</Button>
										</div>
									)}
								</div>

								{open && (
									<div className="border-t bg-muted/30 px-4 py-2 pl-16">
										{detail.isPending ? (
											<p className="py-2 text-sm text-muted-foreground">Loading conversations…</p>
										) : detail.isError ? (
											<p className="py-2 text-sm text-destructive">Couldn't load their conversations: {detail.error.message}</p>
										) : detail.data && detail.data.threads.length > 0 ? (
											<ul aria-label={`Conversations from ${entry.sender}`}>
												{detail.data.threads.map((thread) => (
													<li key={thread.id}>
														<Link
															to={`/mail/${mailbox.id}/screener/${thread.id}`}
															className="flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-mail-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
														>
															<span className="min-w-0 flex-1 truncate">{thread.subject || "(no subject)"}</span>
															{thread.hasAttachments && <Paperclip className="size-3.5 shrink-0 text-muted-foreground" aria-label="Has attachments" />}
															<span className="shrink-0 text-xs text-muted-foreground">{formatListDate(thread.lastMessageAt)}</span>
														</Link>
													</li>
												))}
											</ul>
										) : (
											<p className="py-2 text-sm text-muted-foreground">No conversations waiting from this sender.</p>
										)}
									</div>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}
