import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import { useMailMergeActions, useMailMerges } from "~/lib/mail-merge";

/** Shows a running mail merge above Scheduled, with a way to stop what hasn't gone out. */
export function MailMergeBanner({ mailboxId }: { mailboxId: string }) {
	const { data } = useMailMerges(mailboxId);
	const { cancel } = useMailMergeActions(mailboxId);
	const running = (data ?? []).filter((merge) => merge.status === "running");
	if (!running.length) return null;

	return (
		<div aria-label="Mail merges" className="shrink-0 border-b bg-muted/40">
			{running.map((merge) => (
				<div key={merge.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm">
					<span className="min-w-0 flex-1 truncate">
						Mail merge: <span className="font-medium">{merge.subject}</span>
						<span className="text-muted-foreground">
							{" "}
							— {merge.sent} of {merge.total} sent
							{merge.failed ? `, ${merge.failed} failed` : ""}
						</span>
					</span>
					<Button
						variant="outline"
						size="xs"
						disabled={cancel.isPending}
						onClick={async () => {
							try {
								const stopped = await cancel.mutateAsync(merge.id);
								toast(`Mail merge stopped. ${stopped.cancelled} ${stopped.cancelled === 1 ? "message was" : "messages were"} not sent.`);
							} catch (err) {
								toast.error(`Couldn't stop the merge: ${(err as Error).message}`);
							}
						}}
					>
						Stop remaining
					</Button>
				</div>
			))}
		</div>
	);
}
