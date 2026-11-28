import { Download, FileText, ImageIcon, PackageOpen } from "lucide-react";
import { useState } from "react";
import type { AttachmentInfo } from "../../../shared/api";
import { Button } from "~/components/ui/button";
import { attachmentsZipUrl, attachmentUrl } from "~/lib/api";
import { formatSize } from "~/lib/format";
import { AttachmentPreview, previewKind } from "./AttachmentPreview";

/** The static demo has no server to build a ZIP. */
const canDownloadAll = !import.meta.env.VITE_DEMO;

/** Download cards for a message's real attachments (inline images are shown in the body). */
export function AttachmentList({
	mailboxId,
	messageId,
	attachments,
}: {
	mailboxId: string;
	messageId: string;
	attachments: AttachmentInfo[];
}) {
	const files = attachments.filter((a) => a.disposition === "attachment");
	const [preview, setPreview] = useState<AttachmentInfo | null>(null);
	const [open, setOpen] = useState(false);
	if (files.length === 0) return null;

	const show = (a: AttachmentInfo) => {
		setPreview(a);
		setOpen(true);
	};

	return (
		<section className="mt-4 border-t pt-4" aria-label="Attachments">
			<div className="mb-3 flex items-center gap-3">
				<h3 className="text-sm font-medium">
					{files.length} attachment{files.length === 1 ? "" : "s"}
				</h3>
				{canDownloadAll && files.length > 1 && (
					<Button variant="outline" size="xs" className="ml-auto rounded-full" asChild>
						<a href={attachmentsZipUrl(mailboxId, messageId)} download="attachments.zip">
							<PackageOpen aria-hidden /> Download all
						</a>
					</Button>
				)}
			</div>
			<ul className="flex flex-wrap gap-3">
				{files.map((a) => {
					const Icon = a.mimeType.startsWith("image/") ? ImageIcon : FileText;
					const previewable = previewKind(a.mimeType) !== null;
					const body = (
						<>
							<Icon className="size-8 shrink-0 text-red-600" aria-hidden />
							<span className="flex min-w-0 flex-1 flex-col text-left">
								<span className="truncate font-medium" title={a.filename}>
									{a.filename}
								</span>
								<span className="text-muted-foreground text-xs">{formatSize(a.size)}</span>
							</span>
						</>
					);
					const className = "flex min-w-0 flex-1 items-center gap-3 p-3 text-sm";
					return (
						<li key={a.id} className="flex w-64 items-center rounded-lg border bg-mail-surface transition-colors hover:bg-mail-hover">
							{previewable ? (
								<button type="button" onClick={() => show(a)} className={className} aria-label={`Preview ${a.filename}`}>
									{body}
								</button>
							) : (
								<a href={attachmentUrl(mailboxId, messageId, a.id)} download={a.filename} className={className}>
									{body}
								</a>
							)}
							<a
								href={attachmentUrl(mailboxId, messageId, a.id)}
								download={a.filename}
								className="mr-2 flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-mail-hover hover:text-foreground"
								aria-label={`Download ${a.filename}`}
							>
								<Download className="size-4" />
							</a>
						</li>
					);
				})}
			</ul>
			<AttachmentPreview mailboxId={mailboxId} messageId={messageId} attachment={preview} open={open} onOpenChange={setOpen} />
		</section>
	);
}
