/** Internal notes on a conversation: context for the other people who share the mailbox. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { StickyNote, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { THREAD_NOTES_MAX, THREAD_NOTE_MAX_LENGTH, type ThreadDetail, type ThreadNote } from "../../../shared/api";
import { Button } from "~/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "~/components/ui/popover";
import { apiFetch, queryKeys } from "~/lib/api";
import { formatRelativeShort } from "~/lib/format";
import { cn } from "~/lib/utils";
import { shortAddress } from "./AssignmentMenu";

/** Adds a note and keeps the cached conversation in step without a full refetch. */
function useNoteMutations(mailboxId: string, threadId: string) {
	const queryClient = useQueryClient();
	const key = queryKeys.thread(mailboxId, threadId);
	const add = useMutation({
		mutationFn: (body: string) =>
			apiFetch<ThreadNote>(`/mailboxes/${mailboxId}/threads/${threadId}/notes`, {
				method: "POST",
				body: JSON.stringify({ body }),
			}),
		onSuccess: (note) => {
			queryClient.setQueryData<ThreadDetail>(key, (detail) =>
				detail
					? { ...detail, notes: [...detail.notes.filter((existing) => existing.id !== note.id), note].sort((a, b) => a.createdAt - b.createdAt) }
					: detail,
			);
		},
		onError: (err) => toast.error(`Couldn't add the note: ${err.message}`),
	});
	const remove = useMutation({
		mutationFn: (noteId: string) =>
			apiFetch<void>(`/mailboxes/${mailboxId}/threads/${threadId}/notes/${encodeURIComponent(noteId)}`, { method: "DELETE" }),
		onSuccess: (_result, noteId) => {
			queryClient.setQueryData<ThreadDetail>(key, (detail) =>
				detail ? { ...detail, notes: detail.notes.filter((note) => note.id !== noteId) } : detail,
			);
		},
		onError: (err) => toast.error(`Couldn't delete the note: ${err.message}`),
	});
	return { add, remove };
}

export function ThreadNotes({
	mailboxId,
	threadId,
	notes,
	me,
	canModerate,
	readOnly = false,
}: {
	mailboxId: string;
	threadId: string;
	notes: ThreadNote[];
	/** The signed-in person's address: they can always delete their own notes. */
	me: string;
	/** Owners can remove anyone's note. */
	canModerate: boolean;
	readOnly?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const [body, setBody] = useState("");
	const { add, remove } = useNoteMutations(mailboxId, threadId);
	const canAdd = !readOnly && notes.length < THREAD_NOTES_MAX;

	const submit = () => {
		const text = body.trim();
		if (!text || add.isPending) return;
		add.mutate(text, { onSuccess: () => setBody("") });
	};

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button variant="outline" size="sm" className="gap-1.5 rounded-full" aria-label={`Internal notes (${notes.length})`}>
					<StickyNote className={cn("size-4", notes.length > 0 && "text-amber-600 dark:text-amber-400")} aria-hidden />
					<span className="hidden sm:inline">Notes</span>
					{notes.length > 0 && (
						<span className="rounded-full bg-amber-500/15 px-1.5 text-[11px] font-semibold text-amber-700 tabular-nums dark:text-amber-400">
							{notes.length}
						</span>
					)}
				</Button>
			</PopoverTrigger>
			<PopoverContent align="end" className="w-[22rem] max-w-[calc(100vw-2rem)] gap-3 p-3" onOpenAutoFocus={(event) => {
				// Opening the panel to read shouldn't steal focus from the conversation; the
				// textarea takes it only when there is nothing to read yet.
				if (notes.length > 0) event.preventDefault();
			}}>
				<div>
					<p className="font-medium">Internal notes</p>
					<p className="mt-0.5 text-xs text-muted-foreground">Only this mailbox's owners and members can see these. They are not part of the email.</p>
				</div>

				{notes.length > 0 ? (
					<ul className="max-h-64 space-y-3 overflow-y-auto">
						{notes.map((note) => {
							const mine = note.author.toLowerCase() === me.toLowerCase();
							const mayDelete = !readOnly && (mine || canModerate);
							return (
								<li key={note.id} className="rounded-lg bg-amber-50 px-3 py-2 text-sm dark:bg-amber-950/30">
									<div className="flex items-baseline gap-2">
										<span className="text-xs font-medium">{mine ? "You" : shortAddress(note.author)}</span>
										<span className="text-[11px] text-muted-foreground">{formatRelativeShort(note.createdAt)}</span>
										{mayDelete && (
											<button
												type="button"
												onClick={() => remove.mutate(note.id)}
												disabled={remove.isPending}
												className="ml-auto rounded-full p-1 text-muted-foreground hover:bg-black/5 hover:text-foreground disabled:opacity-50 dark:hover:bg-white/10"
												aria-label={mine ? "Delete your note" : `Delete ${shortAddress(note.author)}'s note`}
												title="Delete note"
											>
												<Trash2 className="size-3.5" aria-hidden />
											</button>
										)}
									</div>
									<p className="mt-1 break-words whitespace-pre-wrap">{note.body}</p>
								</li>
							);
						})}
					</ul>
				) : (
					<p className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
						No notes yet. Leave context for the rest of the team.
					</p>
				)}

				{!readOnly && (
					<form
						className="grid gap-2"
						onSubmit={(event) => {
							event.preventDefault();
							submit();
						}}
					>
						<textarea
							value={body}
							onChange={(event) => setBody(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
									event.preventDefault();
									submit();
								}
							}}
							placeholder={canAdd ? "Add a note for the team…" : `This conversation has ${THREAD_NOTES_MAX} notes`}
							aria-label="New internal note"
							maxLength={THREAD_NOTE_MAX_LENGTH}
							disabled={!canAdd || add.isPending}
							rows={3}
							className="w-full resize-y rounded-lg border bg-transparent px-2.5 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
						/>
						<div className="flex items-center justify-between gap-2">
							<span className="text-[11px] text-muted-foreground">
								{body.length > 0 ? `${body.length}/${THREAD_NOTE_MAX_LENGTH}` : "⌘↵ to add"}
							</span>
							<Button type="submit" size="sm" className="rounded-full" disabled={!canAdd || !body.trim() || add.isPending}>
								{add.isPending ? "Adding…" : "Add note"}
							</Button>
						</div>
					</form>
				)}
			</PopoverContent>
		</Popover>
	);
}
