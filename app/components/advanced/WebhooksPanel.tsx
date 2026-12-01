/** Advanced → Webhooks: signed events sent to another service. */
import { Webhook } from "lucide-react";

/** The tab is replaced by the webhooks feature; this keeps the shell honest until then. */
export function WebhooksPanel({ mailboxId }: { mailboxId: string }) {
	return (
		<section className="rounded-2xl bg-mail-surface p-6 shadow-xs">
			<h2 className="flex items-center gap-2 text-base font-medium">
				<Webhook className="size-5 text-muted-foreground" aria-hidden /> Webhooks
			</h2>
			<p className="mt-2 max-w-prose text-sm text-muted-foreground">
				Send a signed event to your own service when mail arrives for{" "}
				<span className="font-medium text-foreground">{mailboxId}</span>, is sent, bounces, is opened or is clicked.
				Endpoints and their delivery history live here.
			</p>
		</section>
	);
}
