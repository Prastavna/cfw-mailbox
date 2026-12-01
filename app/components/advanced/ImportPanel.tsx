/** Advanced → Import: bring mail in from another provider. */
import { Upload } from "lucide-react";

/** The tab is replaced by the import feature; this keeps the shell honest until then. */
export function ImportPanel({ mailboxId }: { mailboxId: string }) {
	return (
		<section className="rounded-2xl bg-mail-surface p-6 shadow-xs">
			<h2 className="flex items-center gap-2 text-base font-medium">
				<Upload className="size-5 text-muted-foreground" aria-hidden /> Import mail
			</h2>
			<p className="mt-2 max-w-prose text-sm text-muted-foreground">
				Bring old mail into <span className="font-medium text-foreground">{mailboxId}</span> from an mbox export, a single
				.eml file, or a zip of .eml files. Nothing is sent anywhere; the files are read once and stored in this mailbox.
			</p>
		</section>
	);
}
