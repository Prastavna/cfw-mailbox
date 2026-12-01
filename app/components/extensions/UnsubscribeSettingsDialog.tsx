import { Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { UnsubscribeSettings } from "../../../shared/extensions";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Switch } from "~/components/ui/switch";
import { useSaveUnsubscribe, useUnsubscribe } from "~/lib/extensions";

/** Each user's own Unsubscribe settings. The history lives on the sidebar page. */
export function UnsubscribeSettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
	const { data } = useUnsubscribe(open);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Unsubscribe</DialogTitle>
					<DialogDescription>
						Adds an Unsubscribe button to conversations. It reads the message's own List-Unsubscribe headers, so where a sender supports one-click,
						stopping their mail takes one click. Settings are yours alone; they apply in every mailbox you open.
					</DialogDescription>
				</DialogHeader>
				{data ? <UnsubscribeForm key={String(open)} saved={data} onDone={() => onOpenChange(false)} /> : <Loader2 className="mx-auto my-8 animate-spin text-muted-foreground" />}
			</DialogContent>
		</Dialog>
	);
}

function UnsubscribeForm({ saved, onDone }: { saved: UnsubscribeSettings; onDone: () => void }) {
	const save = useSaveUnsubscribe();
	const [enabled, setEnabled] = useState(saved.enabled);

	const submit = async (e: React.FormEvent) => {
		e.preventDefault();
		try {
			await save.mutateAsync({ enabled });
			toast(enabled ? "Unsubscribe is on." : "Unsubscribe is off.");
			onDone();
		} catch (err) {
			toast.error(`Couldn't save: ${(err as Error).message}`);
		}
	};

	return (
		<form onSubmit={submit} className="flex flex-col gap-5">
			<label className="flex items-center justify-between gap-4 rounded-lg border p-3">
				<span className="flex flex-col gap-0.5">
					<span className="text-sm font-medium">Turn on Unsubscribe</span>
					<span className="text-xs text-muted-foreground">Adds an Unsubscribe button to the conversation header and a page in the sidebar.</span>
				</span>
				<Switch checked={enabled} onCheckedChange={setEnabled} aria-label="Turn on Unsubscribe" />
			</label>

			{enabled && saved.history.length > 0 && (
				<p className="text-xs text-muted-foreground">
					You've unsubscribed from {saved.history.length} {saved.history.length === 1 ? "sender" : "senders"}. They're listed on the page.
				</p>
			)}
			<p className="text-xs text-muted-foreground">
				One-click is offered by the sender, not by this server: when a message has no such link, the sender's page opens instead or the address is shown.
			</p>

			<DialogFooter>
				<Button type="submit" disabled={save.isPending}>
					{save.isPending ? "Saving…" : "Save"}
				</Button>
			</DialogFooter>
		</form>
	);
}
