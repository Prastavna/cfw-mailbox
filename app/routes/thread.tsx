import { useParams, useSearchParams } from "react-router";
import { ThreadView } from "~/components/mail/ThreadView";
import { resolveFolder, SEARCH_SEGMENT } from "~/lib/folders";
import { searchListKey } from "~/lib/api";
import { useMailboxContext } from "~/lib/mailbox-context";

export default function ThreadRoute() {
	const { folder = "", threadId = "" } = useParams();
	const [params] = useSearchParams();
	const { mailbox, labels, actions, composer, readOnly } = useMailboxContext();
	const search = folder === SEARCH_SEGMENT;
	const query = params.get("q") ?? "";
	// A conversation opened from the unified list returns to that list. Its
	// label and search query travel along so the list comes back as it was.
	const fromUnified = params.get("from") === "unified";
	const unifiedLabel = params.get("label") ?? "INBOX";
	const suffixParams = new URLSearchParams();
	if (search) suffixParams.set("q", query);
	if (fromUnified) {
		suffixParams.set("from", "unified");
		suffixParams.set("label", unifiedLabel);
	}
	const suffix = suffixParams.size ? `?${suffixParams}` : "";
	const backParams = new URLSearchParams();
	if (unifiedLabel !== "INBOX") backParams.set("label", unifiedLabel);
	if (query) backParams.set("q", query);
	const backHref = fromUnified
		? `/unified${backParams.size ? `?${backParams}` : ""}`
		: `/mail/${mailbox.id}/${folder}${search ? `?q=${encodeURIComponent(query)}` : ""}`;
	const labelId = search ? "ALL" : (resolveFolder(folder, labels)?.labelId ?? "");
	return (
		<ThreadView
			mailboxId={mailbox.id}
			mailboxAddress={mailbox.address}
			threadId={threadId}
			backHref={backHref}
			currentLabelId={labelId}
			listKey={search ? searchListKey(query) : labelId}
			hrefFor={(id) => `/mail/${mailbox.id}/${folder}/${id}${suffix}`}
			labels={labels}
			actions={actions}
			composer={composer}
			readOnly={readOnly}
		/>
	);
}
