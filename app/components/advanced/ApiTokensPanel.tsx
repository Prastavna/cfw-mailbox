/** Advanced → API tokens: scoped credentials for scripts, agents and MCP clients. */
import { KeyRound } from "lucide-react";

/** The tab is replaced by the tokens feature; this keeps the shell honest until then. */
export function ApiTokensPanel({ mailboxId }: { mailboxId: string }) {
	return (
		<section className="rounded-2xl bg-mail-surface p-6 shadow-xs">
			<h2 className="flex items-center gap-2 text-base font-medium">
				<KeyRound className="size-5 text-muted-foreground" aria-hidden /> API tokens
			</h2>
			<p className="mt-2 max-w-prose text-sm text-muted-foreground">
				Tokens let a script or an AI agent act on <span className="font-medium text-foreground">{mailboxId}</span> with
				only the scopes and mailboxes you choose. Every token send waits for your approval unless the mailbox says
				otherwise.
			</p>
		</section>
	);
}
