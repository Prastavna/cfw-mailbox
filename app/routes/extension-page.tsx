import { Suspense } from "react";
import { useParams } from "react-router";
import { extensionPage } from "~/components/extensions/registry";
import { Skeleton } from "~/components/ui/skeleton";
import { useMailboxContext } from "~/lib/mailbox-context";

/** /mail/:mailboxId/ext/:extensionId: an extension's own page, from the UI registry. */
export default function ExtensionPageRoute() {
	const { extensionId = "" } = useParams();
	const context = useMailboxContext();
	const page = extensionPage(extensionId);
	if (!page) {
		return <p className="p-8 text-center text-sm text-muted-foreground">There's no page for that extension.</p>;
	}
	const Page = page.Component;
	// Pages are lazy chunks, like the rest of an extension's UI.
	return (
		<Suspense fallback={<Skeleton className="m-4 h-64 rounded-xl" />}>
			<Page {...context} />
		</Suspense>
	);
}
