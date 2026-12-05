import { Mail } from "lucide-react";
import { useEffect } from "react";
import { Outlet, useMatch, useParams, useSearchParams } from "react-router";
import { MailMergeBanner } from "~/components/mail/MailMergeBanner";
import { ThreadList } from "~/components/mail/ThreadList";
import { SplitPane } from "~/components/mail/SplitPane";
import { useMediaQuery } from "~/hooks/use-media-query";
import { resolveFolder, SEARCH_SEGMENT } from "~/lib/folders";
import { useMailboxContext } from "~/lib/mailbox-context";
import { SPLIT_VIEW_QUERY, useSplitView } from "~/lib/split-view";

/** The conversation list, with the open conversation beside or below it when split view is on. */
export default function FolderRoute() {
	const { folder = "" } = useParams();
	const [params] = useSearchParams();
	const context = useMailboxContext();
	const { mailbox, labels, actions, composer, readOnly } = context;
	const query = folder === SEARCH_SEGMENT ? (params.get("q") ?? "") : undefined;
	// Search results behave like All Mail for actions and label chips.
	const resolved = query !== undefined ? { labelId: "ALL", name: "Search results" } : resolveFolder(folder, labels);
	const unread = query === undefined ? (labels?.find((l) => l.id === resolved?.labelId)?.unread ?? 0) : 0;
	const thread = useMatch("/mail/:mailboxId/:folder/:threadId");
	const reading = !!thread;
	const splitSetting = useSplitView();
	const wide = useMediaQuery(SPLIT_VIEW_QUERY);
	const split = wide ? splitSetting : "none";

	useEffect(() => {
		// The open conversation owns the title while it is on screen.
		if (reading || !resolved) return;
		const name = query !== undefined ? `Search results for "${query}"` : resolved.name;
		document.title = `${name}${unread ? ` (${unread})` : ""} - ${mailbox.address} - Mail`;
	}, [reading, resolved?.name, query, unread, mailbox.address]);

	if (!resolved) {
		return labels ? <p className="text-muted-foreground p-10 text-center text-sm">This label doesn't exist.</p> : null;
	}

	const list = (
		<div className="flex h-full min-h-0 flex-col">
			{resolved.labelId === "OUTBOX" && <MailMergeBanner mailboxId={mailbox.id} />}
			<div className="min-h-0 flex-1">
				<ThreadList
					key={`${mailbox.id}:${query !== undefined ? `search:${query}` : resolved.labelId}`}
					mailboxId={mailbox.id}
					mailboxAddress={mailbox.address}
					folderSegment={folder}
					labelId={resolved.labelId}
					folderName={resolved.name}
					labels={labels}
					actions={actions}
					composer={composer}
					readOnly={readOnly}
					query={query}
					shortcutsEnabled={!reading}
					activeThreadId={thread?.params.threadId}
					compact={split === "vertical"}
				/>
			</div>
		</div>
	);

	if (split === "none") return reading ? <Outlet context={context} /> : list;

	return (
		<SplitPane
			key={split}
			mode={split}
			list={list}
			pane={reading ? <Outlet context={context} /> : <EmptyReadingPane />}
		/>
	);
}

function EmptyReadingPane() {
	return (
		<div className="text-muted-foreground flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
			<Mail className="size-10 opacity-25" aria-hidden />
			<p className="text-sm">Select a conversation to read it here.</p>
		</div>
	);
}
