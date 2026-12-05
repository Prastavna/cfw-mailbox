import { useEffect } from "react";
import { SettingsPanel } from "~/components/mail/SettingsPanel";
import { useMailboxContext } from "~/lib/mailbox-context";

/** /mail/:mailboxId/settings: per-mailbox preferences, with the tab in the URL. */
export default function SettingsRoute() {
	const { mailbox, labels, readOnly } = useMailboxContext();

	useEffect(() => {
		document.title = `Settings - ${mailbox.address} - Mail`;
	}, [mailbox.address]);

	return (
		<div className="flex h-full flex-col">
			<header className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
				<div className="mr-auto">
					<h1 className="text-lg font-medium">Settings</h1>
					<p className="text-muted-foreground text-xs">{mailbox.address}</p>
				</div>
			</header>
			<SettingsPanel
				mailboxId={mailbox.id}
				address={mailbox.address}
				aliases={mailbox.aliases}
				aliasNames={mailbox.aliasNames}
				labels={labels}
				readOnly={readOnly}
			/>
		</div>
	);
}
