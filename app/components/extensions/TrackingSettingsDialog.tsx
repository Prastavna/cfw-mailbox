import { Loader2, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { TrackingSettings } from "../../../shared/extensions";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Switch } from "~/components/ui/switch";
import { useSaveTrackingSettings, useTrackingSettings } from "~/lib/extensions";

/** Each user's own Open Tracking settings. */
export function TrackingSettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
	const { data } = useTrackingSettings(open);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Open Tracking</DialogTitle>
					<DialogDescription>
						Adds a small invisible image to messages you choose to track, so this server can record when a mail app fetches it. Settings are
						yours alone; they apply in every mailbox you open.
					</DialogDescription>
				</DialogHeader>
				{data ? <TrackingForm key={String(open)} saved={data} onDone={() => onOpenChange(false)} /> : <Loader2 className="mx-auto my-8 animate-spin text-muted-foreground" />}
			</DialogContent>
		</Dialog>
	);
}

function TrackingForm({ saved, onDone }: { saved: TrackingSettings; onDone: () => void }) {
	const save = useSaveTrackingSettings();
	const [enabled, setEnabled] = useState(saved.enabled);
	const [trackByDefault, setTrackByDefault] = useState(saved.trackByDefault);

	const submit = async (e: React.FormEvent) => {
		e.preventDefault();
		try {
			await save.mutateAsync({ enabled, trackByDefault });
			toast(enabled ? "Open Tracking is on." : "Open Tracking is off.");
			onDone();
		} catch (err) {
			toast.error(`Couldn't save: ${(err as Error).message}`);
		}
	};

	return (
		<form onSubmit={submit} className="flex flex-col gap-5">
			<label className="flex items-center justify-between gap-4 rounded-lg border p-3">
				<span className="flex flex-col gap-0.5">
					<span className="text-sm font-medium">Turn on Open Tracking</span>
					<span className="text-xs text-muted-foreground">Adds a “Track opens and clicks” switch to the composer.</span>
				</span>
				<Switch checked={enabled} onCheckedChange={setEnabled} aria-label="Turn on Open Tracking" />
			</label>

			<label className="flex items-center justify-between gap-4 rounded-lg border p-3">
				<span className="flex flex-col gap-0.5">
					<span className="text-sm font-medium">Track new messages by default</span>
					<span className="text-xs text-muted-foreground">You can still turn it off for any message.</span>
				</span>
				<Switch checked={trackByDefault} onCheckedChange={setTrackByDefault} aria-label="Track new messages by default" disabled={!enabled} />
			</label>

			{!saved.ready && (
				<p className="flex items-start gap-1.5 text-xs text-destructive">
					<ShieldAlert className="mt-px size-3.5 shrink-0" aria-hidden />
					The server can't record opens yet: an administrator needs to set the <code>TRACKING_SECRET</code> secret.
				</p>
			)}

			<p className="text-xs text-muted-foreground">
				Opens are approximate. Mail apps and privacy proxies may fetch the image when a message is delivered, and many block remote images until
				the reader asks for them.
			</p>

			<DialogFooter>
				<Button type="submit" disabled={save.isPending}>
					{save.isPending ? "Saving…" : "Save"}
				</Button>
			</DialogFooter>
		</form>
	);
}
