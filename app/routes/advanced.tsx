import { KeyRound, Upload, Webhook } from "lucide-react";
import { useEffect, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { useMailboxContext } from "~/lib/mailbox-context";
import { ApiTokensPanel } from "~/components/advanced/ApiTokensPanel";
import { ImportPanel } from "~/components/advanced/ImportPanel";
import { WebhooksPanel } from "~/components/advanced/WebhooksPanel";

type AdvancedTab = "import" | "tokens" | "webhooks";

/**
 * /mail/:mailboxId/advanced: the deployment-facing corner of a mailbox.
 *
 * Import belongs to the mailbox, so members and owners see it. Tokens and
 * webhooks reach beyond one mailbox, so only administrators get those tabs.
 */
export default function AdvancedRoute() {
	const { me, mailbox, readOnly } = useMailboxContext();
	const [tab, setTab] = useState<AdvancedTab>("import");

	useEffect(() => {
		document.title = `Advanced - ${mailbox.address} - Mail`;
	}, [mailbox.address]);

	const admin = me.isAdmin;
	return (
		<div className="flex h-full flex-col">
			<header className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
				<div className="mr-auto">
					<h1 className="text-lg font-medium">Advanced</h1>
					<p className="text-muted-foreground text-xs">{mailbox.address}</p>
				</div>
			</header>

			<Tabs
				value={tab}
				onValueChange={(value) => setTab(value as AdvancedTab)}
				className="flex min-h-0 flex-1 flex-col"
			>
				<div className="border-b px-4 pt-3">
					<TabsList className="h-auto justify-start gap-1 bg-transparent p-0">
						<TabsTrigger value="import" className="gap-1.5 rounded-t-md rounded-b-none px-3 py-2">
							<Upload className="size-4" aria-hidden /> Import
						</TabsTrigger>
						{admin && (
							<TabsTrigger value="tokens" className="gap-1.5 rounded-t-md rounded-b-none px-3 py-2">
								<KeyRound className="size-4" aria-hidden /> API tokens
							</TabsTrigger>
						)}
						{admin && (
							<TabsTrigger value="webhooks" className="gap-1.5 rounded-t-md rounded-b-none px-3 py-2">
								<Webhook className="size-4" aria-hidden /> Webhooks
							</TabsTrigger>
						)}
					</TabsList>
				</div>

				<div className="min-h-0 flex-1 overflow-y-auto p-4">
					<TabsContent value="import" className="mt-0">
						{readOnly ? (
							<p className="rounded-2xl bg-mail-surface p-6 text-sm text-muted-foreground shadow-xs">
								Importing mail changes this mailbox, so a read-only delegate can't start one.
							</p>
						) : (
							<ImportPanel mailboxId={mailbox.id} />
						)}
					</TabsContent>
					{admin && (
						<TabsContent value="tokens" className="mt-0">
							<ApiTokensPanel mailboxId={mailbox.id} />
						</TabsContent>
					)}
					{admin && (
						<TabsContent value="webhooks" className="mt-0">
							<WebhooksPanel mailboxId={mailbox.id} />
						</TabsContent>
					)}
				</div>
			</Tabs>
		</div>
	);
}
