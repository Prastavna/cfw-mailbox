/** Advanced → Import: bring mail in from another provider. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Pause, Play, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import {
	IMPORT_LIMITS,
	type CreateImportResponse,
	type ImportJob,
	type ImportKind,
	type ImportStatus,
} from "../../../shared/api";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { apiFetch } from "~/lib/api";
import { formatRelativeShort, formatSize } from "~/lib/format";

const importsKey = (mailboxId: string) => ["mailbox", mailboxId, "imports"] as const;

const STATUS_LABEL: Record<ImportStatus, string> = {
	uploading: "Uploading",
	queued: "Queued",
	running: "Importing",
	paused: "Paused",
	done: "Done",
	failed: "Failed",
	cancelled: "Cancelled",
};

const STATUS_VARIANT: Record<ImportStatus, "default" | "secondary" | "destructive" | "outline"> = {
	uploading: "secondary",
	queued: "secondary",
	running: "default",
	paused: "outline",
	done: "secondary",
	failed: "destructive",
	cancelled: "outline",
};

const ACTIVE: ImportStatus[] = ["uploading", "queued", "running"];

function kindOf(file: File): ImportKind | null {
	const name = file.name.toLowerCase();
	if (name.endsWith(".mbox")) return "mbox";
	if (name.endsWith(".eml")) return "eml";
	if (name.endsWith(".zip")) return "zip";
	return null;
}

/** Imported mail can be read, searched and opened like anything else; this panel only starts the copy. */
export function ImportPanel({ mailboxId }: { mailboxId: string }) {
	const queryClient = useQueryClient();
	const input = useRef<HTMLInputElement>(null);
	const jobs = useQuery({
		queryKey: importsKey(mailboxId),
		queryFn: () => apiFetch<ImportJob[]>(`/mailboxes/${mailboxId}/imports`),
		// Watch running jobs; stop polling once everything has settled.
		refetchInterval: (query) => ((query.state.data ?? []).some((job) => ACTIVE.includes(job.status)) ? 2000 : false),
	});
	const [uploading, setUploading] = useState<{ filename: string; sent: number; size: number } | null>(null);
	const [error, setError] = useState<string | null>(null);

	const refresh = () => queryClient.invalidateQueries({ queryKey: importsKey(mailboxId) });

	const pause = useMutation({
		mutationFn: (id: string) => apiFetch<ImportJob>(`/mailboxes/${mailboxId}/imports/${id}/pause`, { method: "POST" }),
		onSuccess: () => void refresh(),
		onError: (err) => toast.error(`Couldn't pause the import: ${err.message}`),
	});
	const resume = useMutation({
		mutationFn: (id: string) => apiFetch<ImportJob>(`/mailboxes/${mailboxId}/imports/${id}/resume`, { method: "POST" }),
		onSuccess: () => void refresh(),
		onError: (err) => toast.error(`Couldn't resume the import: ${err.message}`),
	});
	const cancel = useMutation({
		mutationFn: (id: string) => apiFetch<ImportJob>(`/mailboxes/${mailboxId}/imports/${id}/cancel`, { method: "POST" }),
		onSuccess: () => {
			toast("Import cancelled.");
			void refresh();
		},
		onError: (err) => toast.error(`Couldn't cancel the import: ${err.message}`),
	});

	async function upload(file: File) {
		setError(null);
		const kind = kindOf(file);
		if (!kind) {
			setError("Choose an .mbox, .eml or .zip file.");
			return;
		}
		if (file.size === 0) {
			setError("That file is empty.");
			return;
		}
		if (file.size > IMPORT_LIMITS.maxBytes) {
			setError("Import files can be at most 2 GB.");
			return;
		}
		if (kind === "zip" && file.size > IMPORT_LIMITS.zipBytes) {
			setError("ZIP files can be at most 100 MB. Unzip it and import the .eml files instead.");
			return;
		}

		setUploading({ filename: file.name, sent: 0, size: file.size });
		try {
			const created = await apiFetch<CreateImportResponse>(`/mailboxes/${mailboxId}/imports`, {
				method: "POST",
				body: JSON.stringify({ kind, filename: file.name, size: file.size }),
			});
			const parts: { partNumber: number; etag: string }[] = [];
			for (let offset = 0, partNumber = 1; offset < file.size; offset += created.partSize, partNumber++) {
				const chunk = file.slice(offset, offset + created.partSize);
				const part = await apiFetch<{ etag: string }>(`/mailboxes/${mailboxId}/imports/${created.importId}/parts/${partNumber}`, {
					method: "PUT",
					body: chunk,
					headers: { "content-type": "application/octet-stream" },
				});
				parts.push({ partNumber, etag: part.etag });
				setUploading({ filename: file.name, sent: Math.min(offset + chunk.size, file.size), size: file.size });
			}
			await apiFetch<ImportJob>(`/mailboxes/${mailboxId}/imports/${created.importId}/complete`, {
				method: "POST",
				body: JSON.stringify({ parts }),
			});
			toast(`Uploaded ${file.name}. The import will run in the background.`);
			void refresh();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setUploading(null);
			if (input.current) input.current.value = "";
		}
	}

	const busy = uploading !== null;

	return (
		<section className="grid gap-4">
			<div>
				<h2 className="flex items-center gap-2 text-base font-medium">
					<Upload className="size-5 text-muted-foreground" aria-hidden /> Import mail
				</h2>
				<p className="mt-1 max-w-prose text-sm text-muted-foreground">
					Bring old mail in from a Google Takeout or Thunderbird <strong>.mbox</strong>, a single <strong>.eml</strong>, or a{" "}
					<strong>.zip</strong> of .eml files. The file is uploaded in parts and read in the background, so you can leave this page.
				</p>
			</div>

			<div className="rounded-2xl bg-mail-surface p-4 shadow-xs">
				<div className="flex flex-wrap items-center gap-3">
					<Input
						ref={input}
						type="file"
						accept=".mbox,.eml,.zip"
						aria-label="Choose a mail file to import"
						disabled={busy}
						onChange={(event) => {
							const file = event.target.files?.[0];
							if (file) void upload(file);
						}}
						className="max-w-md"
					/>
					<p className="text-xs text-muted-foreground">At most 2 GB (100 MB for a .zip). Nothing is sent anywhere else.</p>
				</div>

				{uploading && (
					<div className="mt-3">
						<p className="text-sm">
							Uploading {uploading.filename} ({formatSize(uploading.sent)} of {formatSize(uploading.size)})
						</p>
						<div
							className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted"
							role="progressbar"
							aria-label={`Uploading ${uploading.filename}`}
							aria-valuenow={Math.round((uploading.sent / uploading.size) * 100)}
							aria-valuemin={0}
							aria-valuemax={100}
						>
							<div className="h-full bg-primary transition-[width]" style={{ width: `${Math.max(1, (uploading.sent / uploading.size) * 100)}%` }} />
						</div>
					</div>
				)}

				{error && <p className="mt-3 text-sm text-destructive">{error}</p>}

				<dl className="mt-4 grid gap-2 text-xs text-muted-foreground sm:grid-cols-2">
					<div>
						<dt className="font-medium text-foreground">Kept</dt>
						<dd>Every message with its date, sender, recipients, labels, read/starred state and attachments.</dd>
					</div>
					<div>
						<dt className="font-medium text-foreground">Skipped</dt>
						<dd>Messages over 25 MB, copies already in this mailbox, and anything in a ZIP that isn't an .eml file.</dd>
					</div>
					<div className="sm:col-span-2">
						<dt className="font-medium text-foreground">Not run for imported mail</dt>
						<dd>Filters, the Screener, vacation replies, notifications and webhooks. Imported conversations don't count as new mail.</dd>
					</div>
				</dl>
			</div>

			<div>
				<h3 className="mb-2 text-sm font-medium">Imports</h3>
				{jobs.isPending ? (
					<p className="text-sm text-muted-foreground">Loading…</p>
				) : jobs.isError ? (
					<p className="text-sm text-destructive">Couldn't load imports: {jobs.error.message}</p>
				) : jobs.data.length === 0 ? (
					<p className="rounded-2xl bg-mail-surface p-6 text-sm text-muted-foreground shadow-xs">
						No imports yet. Choose a file above; a large mailbox can take a while, and you can pause it at any time.
					</p>
				) : (
					<ul className="grid gap-2">
						{jobs.data.map((job) => (
							<ImportRow
								key={job.id}
								job={job}
								pausing={pause.isPending}
								resuming={resume.isPending}
								cancelling={cancel.isPending}
								onPause={() => pause.mutate(job.id)}
								onResume={() => resume.mutate(job.id)}
								onCancel={() => cancel.mutate(job.id)}
							/>
						))}
					</ul>
				)}
			</div>
		</section>
	);
}

function ImportRow({
	job,
	pausing,
	resuming,
	cancelling,
	onPause,
	onResume,
	onCancel,
}: {
	job: ImportJob;
	pausing: boolean;
	resuming: boolean;
	cancelling: boolean;
	onPause: () => void;
	onResume: () => void;
	onCancel: () => void;
}) {
	const counted = job.imported + job.skipped + job.failed;
	// mbox and .eml record a byte offset; a ZIP records an entry index, whose total we don't know.
	const percent =
		job.size > 0 && job.cursor !== null && job.kind !== "zip" ? Math.min(100, (Number(job.cursor) / job.size) * 100) : null;
	return (
		<li className="rounded-2xl bg-mail-surface p-4 shadow-xs">
			<div className="flex flex-wrap items-start gap-2">
				<div className="mr-auto min-w-0">
					<p className="flex flex-wrap items-center gap-2 font-medium">
						<span className="truncate">{job.filename}</span>
						<Badge variant={STATUS_VARIANT[job.status]}>{STATUS_LABEL[job.status]}</Badge>
						<Badge variant="outline">{job.kind}</Badge>
					</p>
					<p className="mt-1 text-xs text-muted-foreground">
						{formatSize(job.size)} · {job.imported.toLocaleString()} imported · {job.skipped.toLocaleString()} skipped ·{" "}
						{job.failed.toLocaleString()} failed · started {formatRelativeShort(job.createdAt)}
					</p>
				</div>
				<div className="flex gap-1">
					{(job.status === "queued" || job.status === "running") && (
						<Button variant="ghost" size="icon-sm" aria-label={`Pause import of ${job.filename}`} disabled={pausing} onClick={onPause}>
							<Pause className="size-4" />
						</Button>
					)}
					{job.status === "paused" && (
						<Button variant="ghost" size="icon-sm" aria-label={`Resume import of ${job.filename}`} disabled={resuming} onClick={onResume}>
							<Play className="size-4" />
						</Button>
					)}
					{job.status !== "done" && job.status !== "cancelled" && (
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label={`Cancel import of ${job.filename}`}
							disabled={cancelling}
							onClick={onCancel}
						>
							<Ban className="size-4" />
						</Button>
					)}
				</div>
			</div>

			{job.status === "running" && (
				<div className="mt-2">
					{percent === null ? (
						<p className="text-xs text-muted-foreground">Reading entries…</p>
					) : (
						<div
							className="h-1 overflow-hidden rounded-full bg-muted"
							role="progressbar"
							aria-label={`Import progress for ${job.filename}`}
							aria-valuenow={Math.round(percent)}
							aria-valuemin={0}
							aria-valuemax={100}
						>
							<div className="h-full bg-primary transition-[width]" style={{ width: `${Math.max(1, percent)}%` }} />
						</div>
					)}
				</div>
			)}

			{counted > 0 && job.status !== "running" && (
				<p className="mt-2 text-xs text-muted-foreground">
					{job.status === "paused" ? "Paused" : job.status === "cancelled" ? "Cancelled" : "Finished"} after{" "}
					{counted.toLocaleString()} message{counted === 1 ? "" : "s"}.
				</p>
			)}
			{job.error && <p className="mt-2 text-sm text-destructive">{job.error}</p>}
		</li>
	);
}
