import { useInfiniteQuery } from "@tanstack/react-query";
import { ArrowLeft, Inbox, Mail, Paperclip, Star } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import type { UnifiedThreadPage } from "../../shared/api";
import { Button } from "~/components/ui/button";
import { apiFetch, lastMailbox, PAGE_SIZE, useMe } from "~/lib/api";
import { SEARCH_SEGMENT, SYSTEM_FOLDERS } from "~/lib/folders";
import { formatListDate, participantsLabel } from "~/lib/format";
import { cn } from "~/lib/utils";

const FOLDERS = [
	["INBOX", "Inbox"],
	["ASSIGNED", "Assigned to me"],
	["ALL", "All Mail"],
	["STARRED", "Starred"],
	["SENT", "Sent"],
	["SPAM", "Spam"],
	["TRASH", "Trash"],
] as const;

/** The inbox or a search across every mailbox the signed-in person can open. */
export default function UnifiedPage() {
	const { data: me, isPending, error } = useMe();
	const [params] = useSearchParams();
	const navigate = useNavigate();
	const query = params.get("q") ?? "";
	const label = params.get("label") ?? "INBOX";
	const [text, setText] = useState(query);
	useEffect(() => setText(query), [query]);

	const threads = useInfiniteQuery({
		queryKey: ["unified", label, query],
		enabled: !!me && me.mailboxes.length > 0,
		initialPageParam: null as string | null,
		queryFn: ({ pageParam }) => {
			const search = new URLSearchParams({ label, tz: String(new Date().getTimezoneOffset()), limit: String(PAGE_SIZE) });
			if (query) search.set("q", query);
			if (pageParam) search.set("cursor", pageParam);
			return apiFetch<UnifiedThreadPage>(`/unified/threads?${search}`);
		},
		getNextPageParam: (page) => page.nextCursor,
		// There is no single mailbox socket here, so poll while the page is
		// visible. A changed thread may live in any mailbox the person can open.
		refetchInterval: 30_000,
		refetchIntervalInBackground: false,
	});
	const rows = threads.data?.pages.flatMap((page) => page.threads) ?? [];
	const home = me?.mailboxes.find((mailbox) => mailbox.id === lastMailbox()) ?? me?.mailboxes[0];
	const title = query ? `Search all mailboxes for "${query}"` : (FOLDERS.find(([id]) => id === label)?.[1] ?? "Inbox");

	/**
	 * Opens a conversation in its own mailbox. The folder segment keeps the
	 * label context, and `from=unified` sends the back link to this page.
	 */
	const threadHref = (mailboxId: string, threadId: string) => {
		const segment = query ? SEARCH_SEGMENT : (SYSTEM_FOLDERS.find((folder) => folder.labelId === label)?.slug ?? "inbox");
		const params = new URLSearchParams({ from: "unified", label });
		if (query) params.set("q", query);
		return `/mail/${mailboxId}/${segment}/${threadId}?${params}`;
	};

	const go = (next: { q?: string; label?: string }) => {
		const search = new URLSearchParams();
		const nextQuery = next.q ?? "";
		const nextLabel = next.label ?? label;
		if (nextQuery) search.set("q", nextQuery);
		if (nextLabel !== "INBOX") search.set("label", nextLabel);
		navigate(`/unified${search.size ? `?${search}` : ""}`);
	};

	if (isPending) return <div className="min-h-svh bg-mail-canvas" aria-busy />;
	if (error) {
		return <p className="text-destructive p-10 text-center text-sm">Couldn't sign you in: {error.message}</p>;
	}

	return (
		<div className="min-h-svh bg-mail-canvas">
			<header className="flex h-16 items-center gap-3 px-4">
				<Button variant="ghost" size="icon-lg" className="rounded-full" asChild>
					<Link to={home ? `/mail/${home.id}/inbox` : "/"} aria-label="Back to mail">
						<ArrowLeft className="size-5" />
					</Link>
				</Button>
				<Mail className="size-7 text-primary" aria-hidden />
				<h1 className="text-xl">All mailboxes</h1>
				<span className="text-muted-foreground ml-auto text-sm">{me?.email}</span>
			</header>

			<main className="mx-auto flex max-w-4xl flex-col gap-4 px-4 pb-16">
				<form
					role="search"
					className="flex flex-wrap items-center gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						go({ q: text.trim() });
					}}
				>
					<input
						type="search"
						aria-label="Search all mailboxes"
						placeholder="Search every mailbox"
						value={text}
						onChange={(event) => setText(event.target.value)}
						className="h-10 min-w-[12rem] flex-1 rounded-full border bg-mail-surface px-4 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
					/>
					<select
						aria-label="Folder"
						value={label}
						onChange={(event) => go({ q: "", label: event.target.value })}
						className="h-10 rounded-md border bg-transparent px-2 text-sm"
					>
						{FOLDERS.map(([id, name]) => (
							<option key={id} value={id}>
								{name}
							</option>
						))}
					</select>
					<Button type="submit" className="rounded-md px-5">
						Search
					</Button>
					{query && (
						<Button type="button" variant="ghost" onClick={() => { setText(""); go({ q: "" }); }}>
							Clear
						</Button>
					)}
				</form>

				<div className="rounded-2xl bg-mail-surface shadow-xs">
					<div className="flex flex-wrap items-baseline gap-2 border-b px-4 py-3">
						<h2 className="text-base font-medium">{title}</h2>
						<span className="text-muted-foreground text-xs">
							{me?.mailboxes.length ?? 0} mailbox{(me?.mailboxes.length ?? 0) === 1 ? "" : "es"}
						</span>
					</div>
					{threads.isPending ? (
						<p className="text-muted-foreground p-6 text-sm">Loading…</p>
					) : threads.isError ? (
						<p className="text-destructive p-6 text-sm">Couldn't load mail: {threads.error.message}</p>
					) : rows.length === 0 ? (
						<div className="text-muted-foreground flex flex-col items-center gap-2 p-10 text-center">
							<Inbox className="size-9 opacity-30" aria-hidden />
							<p className="text-sm">{query ? "No mail matched in any mailbox." : "Nothing here."}</p>
						</div>
					) : (
						<ul className="divide-y">
							{rows.map((thread) => (
								<li key={`${thread.mailboxId}:${thread.id}`}>
									<Link
										to={threadHref(thread.mailboxId, thread.id)}
										className="flex items-start gap-3 px-4 py-3 text-sm hover:bg-mail-hover"
									>
										<span
											className={cn(
												"mt-1 size-2 shrink-0 rounded-full",
												thread.unread ? "bg-primary" : "bg-transparent",
											)}
											aria-hidden
										/>
										<div className="min-w-0 flex-1">
											<div className="flex flex-wrap items-baseline gap-x-2">
												<span className={cn("min-w-0 truncate", thread.unread && "font-semibold")}>
													{participantsLabel(thread.participants, thread.mailboxAddress)}
												</span>
												<span className="text-muted-foreground truncate text-xs">{thread.mailboxAddress}</span>
												<span className="text-muted-foreground ml-auto shrink-0 text-xs">{formatListDate(thread.lastMessageAt)}</span>
											</div>
											<div className={cn("truncate", thread.unread && "font-medium")}>{thread.subject || "(no subject)"}</div>
											<div className="text-muted-foreground truncate text-xs">{thread.snippet}</div>
										</div>
										<div className="mt-1 flex shrink-0 items-center gap-1 text-muted-foreground">
											{thread.hasAttachments && <Paperclip className="size-3.5" aria-label="Has attachments" />}
											{thread.labelIds.includes("STARRED") && <Star className="size-3.5 fill-current" aria-label="Starred" />}
										</div>
									</Link>
								</li>
							))}
						</ul>
					)}
					{threads.hasNextPage && (
						<div className="flex justify-center border-t p-3">
							<Button variant="outline" size="sm" disabled={threads.isFetchingNextPage} onClick={() => void threads.fetchNextPage()}>
								{threads.isFetchingNextPage ? "Loading…" : "Load more"}
							</Button>
						</div>
					)}
				</div>
			</main>
		</div>
	);
}
