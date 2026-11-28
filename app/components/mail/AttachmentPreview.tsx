import { useEffect, useState } from "react";
import type { AttachmentInfo } from "../../../shared/api";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Skeleton } from "~/components/ui/skeleton";
import { attachmentUrl, previewAttachmentUrl } from "~/lib/api";
import { formatSize } from "~/lib/format";

type PreviewKind = "image" | "pdf" | "text";

const IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/avif"]);
const TEXT = new Set(["text/plain", "text/csv", "text/markdown", "text/calendar", "text/xml", "application/json", "application/xml"]);

/** Which viewer the attachment gets, or null when it can only be downloaded. */
export function previewKind(mimeType: string): PreviewKind | null {
	if (IMAGES.has(mimeType)) return "image";
	if (mimeType === "application/pdf") return "pdf";
	if (TEXT.has(mimeType)) return "text";
	return null;
}

/** Largest text preview we fetch; mail attachments can be 25 MB. */
const MAX_TEXT_PREVIEW = 200_000;

export function AttachmentPreview({
	mailboxId,
	messageId,
	attachment,
	open,
	onOpenChange,
}: {
	mailboxId: string;
	messageId: string;
	attachment: AttachmentInfo | null;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const kind = attachment ? previewKind(attachment.mimeType) : null;
	const src = attachment ? previewAttachmentUrl(mailboxId, messageId, attachment.id) : "";
	const [text, setText] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!open || !attachment || kind !== "text") return;
		let cancelled = false;
		setText(null);
		setError(null);
		fetch(src)
			.then((res) => (res.ok ? res.text() : Promise.reject(new Error(`Couldn't open the file (${res.status}).`))))
			.then((body) => {
				if (!cancelled) setText(body);
			})
			.catch((err: Error) => {
				if (!cancelled) setError(err.message);
			});
		return () => {
			cancelled = true;
		};
	}, [open, attachment, kind, src]);

	if (!attachment) return null;
	const truncated = text !== null && text.length > MAX_TEXT_PREVIEW;

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-4xl">
				<DialogHeader>
					<DialogTitle className="truncate pr-8">{attachment.filename}</DialogTitle>
					<DialogDescription>
						{formatSize(attachment.size)}
						{truncated ? " · showing the first 200 KB" : ""}
					</DialogDescription>
				</DialogHeader>
				<div className="min-h-40 overflow-auto rounded-md border bg-muted/30 p-3">
					{kind === "image" ? (
						<img src={src} alt={attachment.filename} className="mx-auto max-h-[70vh] max-w-full object-contain" />
					) : kind === "pdf" ? (
						<iframe src={src} title={attachment.filename} className="h-[70vh] w-full rounded-sm border-0 bg-white" />
					) : error ? (
						<p role="alert" className="text-sm text-destructive">
							{error}
						</p>
					) : text === null ? (
						<div className="grid gap-2" aria-busy aria-label="Loading preview">
							<Skeleton className="h-4 w-2/3" />
							<Skeleton className="h-4 w-full" />
							<Skeleton className="h-4 w-5/6" />
						</div>
					) : (
						<pre className="text-xs leading-relaxed whitespace-pre-wrap">{text.slice(0, MAX_TEXT_PREVIEW)}</pre>
					)}
				</div>
				<div className="flex justify-end">
					<Button variant="outline" size="sm" asChild>
						<a href={attachmentUrl(mailboxId, messageId, attachment.id)} download={attachment.filename}>
							Download
						</a>
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}
