import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ClipboardCheck, Pencil, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { ApprovalDetail, ApprovalSummary, MessageDetail, SendResult } from "../../shared/api";
import { EmailBody } from "~/components/mail/EmailBody";
import { ConfirmDialog } from "~/components/mail/LabelDialog";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { apiFetch, queryKeys } from "~/lib/api";
import { useMailboxContext } from "~/lib/mailbox-context";
import { formatListDate } from "~/lib/format";
import { cn } from "~/lib/utils";

const approvalsKey = (mailboxId: string) => [...queryKeys.approvals(mailboxId), "pending"] as const;
const approvalKey = (mailboxId: string, id: string) => [...queryKeys.approvals(mailboxId), id] as const;

const recipients = (list: { name: string; address: string }[]) =>
	list.map((entry) => (entry.name ? `${entry.name} <${entry.address}>` : entry.address)).join(", ");

/** /mail/:mailboxId/approvals: token sends waiting for a person to say yes. */
export default function ApprovalsRoute() {
	const { mailbox, composer, readOnly } = useMailboxContext();
	const queryClient = useQueryClient();
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [rejecting, setRejecting] = useState<ApprovalSummary | null>(null);

	const list = useQuery({
		queryKey: approvalsKey(mailbox.id),
		queryFn: () => apiFetch<ApprovalSummary[]>(`/mailboxes/${mailbox.id}/approvals?status=pending`),
	});
	const approvals = list.data ?? [];
	const selected = approvals.find((a) => a.id === selectedId) ?? approvals[0] ?? null;

	const detail = useQuery({
		queryKey: approvalKey(mailbox.id, selected?.id ?? "none"),
		enabled: selected !== null,
		queryFn: () => apiFetch<ApprovalDetail>(`/mailboxes/${mailbox.id}/approvals/${selected!.id}`),
	});

	useEffect(() => {
		document.title = `Approvals${approvals.length ? ` (${approvals.length})` : ""} - ${mailbox.address} - Mail`;
	}, [approvals.length, mailbox.address]);

	const refresh = () => {
		void queryClient.invalidateQueries({ queryKey: queryKeys.mailbox(mailbox.id) });
	};

	const approve = useMutation({
		mutationFn: ({ id, binding }: { id: string; binding: string }) =>
			apiFetch<SendResult>(`/mailboxes/${mailbox.id}/approvals/${id}/approve`, {
				method: "POST",
				body: JSON.stringify({ binding }),
			}),
		onSuccess: (result) => {
			toast(result.status === "sent" ? "Send approved and sent." : "Send approved.");
			setSelectedId(null);
			refresh();
		},
		onError: (err) => toast.error(`Couldn't approve the send: ${err.message}`),
	});

	const reject = useMutation({
		mutationFn: ({ id, note }: { id: string; note?: string }) =>
			apiFetch<void>(`/mailboxes/${mailbox.id}/approvals/${id}/reject`, {
				method: "POST",
				body: JSON.stringify(note ? { note } : {}),
			}),
		onSuccess: () => {
			toast("Send rejected. The draft was discarded.");
			setRejecting(null);
			setSelectedId(null);
			refresh();
		},
		onError: (err) => toast.error(`Couldn't reject the send: ${err.message}`),
	});

	const preview: MessageDetail | null =
		detail.data && selected
			? {
					id: detail.data.draftId,
					threadId: detail.data.threadId ?? "",
					messageId: null,
					from: { name: mailbox.displayName, address: mailbox.address },
					to: detail.data.to,
					cc: detail.data.cc,
					bcc: detail.data.bcc,
					replyTo: [],
					subject: detail.data.subject,
					snippet: detail.data.snippet,
					sentAt: detail.data.createdAt,
					receivedAt: detail.data.createdAt,
					text: null,
					html: detail.data.html || null,
					labelIds: [],
					attachments: detail.data.attachments,
					authResults: null,
					spamSignals: null,
					openTracking: null,
					delivery: null,
					hasRaw: false,
				}
			: null;

	return (
		<div className="flex h-full min-h-0 flex-col">
			<header className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
				<div className="mr-auto">
					<h1 className="text-lg font-medium">Approvals</h1>
					<p className="text-muted-foreground text-xs">Sends from API tokens waiting for someone in this mailbox.</p>
				</div>
			</header>

			{list.isPending ? (
				<div className="grid gap-2 p-4">
					<Skeleton className="h-16 w-full" />
					<Skeleton className="h-16 w-full" />
				</div>
			) : list.isError ? (
				<p className="p-6 text-sm text-destructive">Couldn't load approvals: {list.error.message}</p>
			) : approvals.length === 0 ? (
				<div className="flex flex-1 flex-col items-center justify-center gap-2 p-10 text-center">
					<ClipboardCheck className="size-8 text-muted-foreground" aria-hidden />
					<p className="text-sm font-medium">Nothing waiting</p>
					<p className="max-w-sm text-sm text-muted-foreground">
						When an API token sends from this mailbox, it waits here until someone approves it.
					</p>
				</div>
			) : (
				<div className="flex min-h-0 flex-1 flex-col md:flex-row">
					<ul className="shrink-0 overflow-y-auto border-b md:w-80 md:border-r md:border-b-0" aria-label="Pending sends">
						{approvals.map((approval) => (
							<li key={approval.id}>
								<button
									type="button"
									onClick={() => setSelectedId(approval.id)}
									className={cn(
										"w-full border-b px-4 py-3 text-left text-sm transition-colors hover:bg-mail-hover",
										selected?.id === approval.id && "bg-mail-active",
									)}
								>
									<span className="flex items-baseline gap-2">
										<span className="min-w-0 flex-1 truncate font-medium">{approval.subject || "(no subject)"}</span>
										<span className="shrink-0 text-xs text-muted-foreground">{formatListDate(approval.createdAt)}</span>
									</span>
									<span className="block truncate text-xs text-muted-foreground">To {recipients(approval.to) || "nobody"}</span>
									<span className="block truncate text-xs text-muted-foreground">
										From {approval.requestedByToken ?? approval.requestedBy}
									</span>
								</button>
							</li>
						))}
					</ul>

					<section className="min-w-0 flex-1 overflow-y-auto p-4" aria-live="polite">
						{detail.isPending && selected ? (
							<Skeleton className="h-48 w-full" />
						) : detail.isError ? (
							<p className="text-sm text-destructive">Couldn't load this send: {detail.error.message}</p>
						) : detail.data ? (
							<div className="grid gap-4">
								<div>
									<h2 className="text-base font-medium">{detail.data.subject || "(no subject)"}</h2>
									<dl className="mt-2 grid gap-1 text-xs text-muted-foreground">
										<div className="flex gap-2">
											<dt className="w-16 shrink-0">To</dt>
											<dd className="break-words text-foreground">{recipients(detail.data.to) || "—"}</dd>
										</div>
										{detail.data.cc.length > 0 && (
											<div className="flex gap-2">
												<dt className="w-16 shrink-0">Cc</dt>
												<dd className="break-words text-foreground">{recipients(detail.data.cc)}</dd>
											</div>
										)}
										{detail.data.bcc.length > 0 && (
											<div className="flex gap-2">
												<dt className="w-16 shrink-0">Bcc</dt>
												<dd className="break-words text-foreground">{recipients(detail.data.bcc)}</dd>
											</div>
										)}
										<div className="flex gap-2">
											<dt className="w-16 shrink-0">Requested by</dt>
											<dd className="text-foreground">{detail.data.requestedByToken ?? detail.data.requestedBy}</dd>
										</div>
										{detail.data.attachments.length > 0 && (
											<div className="flex gap-2">
												<dt className="w-16 shrink-0">Files</dt>
												<dd className="break-words text-foreground">
													{detail.data.attachments.map((a) => a.filename).join(", ")}
												</dd>
											</div>
										)}
									</dl>
								</div>

								{preview && (
									<div className="rounded-2xl border p-4">
										<EmailBody mailboxId={mailbox.id} message={preview} />
									</div>
								)}

								{readOnly ? (
									<p className="text-sm text-muted-foreground">A read-only delegate can't approve or reject sends.</p>
								) : (
									<div className="flex flex-wrap gap-2">
										<Button
											onClick={() => approve.mutate({ id: detail.data.id, binding: detail.data.binding })}
											disabled={approve.isPending}
										>
											<Check aria-hidden /> Approve and send
										</Button>
										<Button
											variant="outline"
											onClick={() => composer.openDraft(detail.data.draftId, detail.data.subject || "Held send")}
										>
											<Pencil aria-hidden /> Edit
										</Button>
										<Button variant="ghost" onClick={() => setRejecting(detail.data)} disabled={reject.isPending}>
											<X aria-hidden /> Reject
										</Button>
									</div>
								)}
							</div>
						) : null}
					</section>
				</div>
			)}

			<ConfirmDialog
				open={rejecting !== null}
				onOpenChange={(open) => !open && setRejecting(null)}
				title="Reject this send?"
				description={`The draft${rejecting?.subject ? ` "${rejecting.subject}"` : ""} is discarded. The token isn't told why.`}
				confirmLabel="Reject"
				onConfirm={() => rejecting && reject.mutate({ id: rejecting.id })}
			/>
		</div>
	);
}
