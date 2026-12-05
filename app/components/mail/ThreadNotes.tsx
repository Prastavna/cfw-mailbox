/** Internal notes on a conversation: context for the other people who share the mailbox. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { StickyNote, Trash2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
	THREAD_MENTIONS_MAX,
	THREAD_NOTES_MAX,
	THREAD_NOTE_MAX_LENGTH,
	type Member,
	type ThreadDetail,
	type ThreadNote,
} from "../../../shared/api";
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
		mutationFn: (input: { body: string; mentions: string[] }) =>
			apiFetch<ThreadNote>(`/mailboxes/${mailboxId}/threads/${threadId}/notes`, {
				method: "POST",
				body: JSON.stringify(input),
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

interface MentionCandidate {
	email: string;
	short: string;
	/** What appears in the note when this person is picked. */
	token: string;
	/** A short name shared by two members can't identify anybody, so use the address. */
	uniqueShort: boolean;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Punctuation that may follow a mention without being part of it. */
const TRAILING_PUNCTUATION = /[.,!?;:)\]]+$/;

/** The @tokens in a note body, lower-cased and stripped of trailing punctuation. */
function mentionTokens(body: string): Set<string> {
	const tokens = new Set<string>();
	for (const match of body.matchAll(/@([^\s@]+)/g)) tokens.add(match[1]!.replace(TRAILING_PUNCTUATION, "").toLowerCase());
	return tokens;
}

/** Plain text, with the @names this note named drawn as mentions. */
function NoteBody({ body, mentions }: { body: string; mentions: string[] }) {
	const byToken = useMemo(() => {
		const map = new Map<string, string>();
		for (const email of mentions) {
			map.set(`@${shortAddress(email)}`.toLowerCase(), email);
			map.set(`@${email}`.toLowerCase(), email);
		}
		return map;
	}, [mentions]);
	if (!byToken.size) return <>{body}</>;
	const pattern = new RegExp(`(${[...byToken.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp).join("|")})(?![\\w@])`, "gi");
	return (
		<>
			{body.split(pattern).map((part, index) => {
				const email = byToken.get(part.toLowerCase());
				return part && email ? (
					<span
						key={index}
						data-mention={email}
						className="rounded bg-amber-500/20 px-0.5 font-medium text-amber-800 dark:text-amber-300"
					>
						{part}
					</span>
				) : (
					part
				);
			})}
		</>
	);
}

export function ThreadNotes({
	mailboxId,
	threadId,
	notes,
	members,
	me,
	canModerate,
	readOnly = false,
}: {
	mailboxId: string;
	threadId: string;
	notes: ThreadNote[];
	/** Everyone who can open the mailbox, for @mentions. */
	members: Member[];
	/** The signed-in person's address: they can always delete their own notes. */
	me: string;
	/** Owners can remove anyone's note. */
	canModerate: boolean;
	readOnly?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const [body, setBody] = useState("");
	// The @token being typed: where it starts, and what follows the @.
	const [suggest, setSuggest] = useState<{ start: number; query: string } | null>(null);
	const [active, setActive] = useState(0);
	const textarea = useRef<HTMLTextAreaElement>(null);
	const { add, remove } = useNoteMutations(mailboxId, threadId);
	const canAdd = !readOnly && notes.length < THREAD_NOTES_MAX;

	// Only owners and members see notes, so a viewer is not somebody you can mention.
	const candidates = useMemo<MentionCandidate[]>(() => {
		const people = members.filter((member) => member.role !== "viewer" && member.userEmail.toLowerCase() !== me.toLowerCase());
		const shortCounts = new Map<string, number>();
		for (const person of people) {
			const short = shortAddress(person.userEmail).toLowerCase();
			shortCounts.set(short, (shortCounts.get(short) ?? 0) + 1);
		}
		return people.map((person) => {
			const short = shortAddress(person.userEmail);
			const uniqueShort = shortCounts.get(short.toLowerCase()) === 1;
			return {
				email: person.userEmail.toLowerCase(),
				short,
				token: `@${uniqueShort ? short : person.userEmail.toLowerCase()}`,
				uniqueShort,
			};
		});
	}, [members, me]);

	// Who the current draft names. Re-derived on submit so editing the text can't
	// notify somebody who is no longer in it.
	const mentioned = useMemo(() => {
		const tokens = mentionTokens(body);
		return candidates
			.filter((candidate) => tokens.has(candidate.email) || (candidate.uniqueShort && tokens.has(candidate.short.toLowerCase())))
			.map((candidate) => candidate.email)
			.slice(0, THREAD_MENTIONS_MAX);
	}, [body, candidates]);

	const options = useMemo(() => {
		if (!suggest) return [];
		const query = suggest.query;
		return candidates
			.filter((candidate) => candidate.short.toLowerCase().startsWith(query) || candidate.email.startsWith(query))
			.slice(0, 6);
	}, [suggest, candidates]);

	const refreshSuggestions = (value: string, caret: number) => {
		const before = value.slice(0, caret);
		const match = /(?:^|[^\w@])@([^\s@]*)$/.exec(before);
		if (!match) {
			setSuggest(null);
			return;
		}
		setSuggest({ start: caret - match[1]!.length - 1, query: match[1]!.toLowerCase() });
		setActive(0);
	};

	const pick = (candidate: MentionCandidate) => {
		const field = textarea.current;
		if (!suggest || !field) return;
		const caret = field.selectionStart ?? body.length;
		const before = body.slice(0, suggest.start);
		const after = body.slice(caret);
		const next = `${before}${candidate.token} ${after}`;
		setBody(next);
		setSuggest(null);
		const position = before.length + candidate.token.length + 1;
		requestAnimationFrame(() => {
			field.focus();
			field.setSelectionRange(position, position);
		});
	};

	const submit = () => {
		const text = body.trim();
		if (!text || add.isPending) return;
		add.mutate(
			{ body: text, mentions: mentioned },
			{
				onSuccess: () => {
					setBody("");
					setSuggest(null);
				},
			},
		);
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
									<p className="mt-1 break-words whitespace-pre-wrap">
										<NoteBody body={note.body} mentions={note.mentions} />
									</p>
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
							ref={textarea}
							value={body}
							onChange={(event) => {
								setBody(event.target.value);
								refreshSuggestions(event.target.value, event.target.selectionStart ?? event.target.value.length);
							}}
							onBlur={() => window.setTimeout(() => setSuggest(null), 120)}
							onKeyDown={(event) => {
								if (options.length > 0) {
									if (event.key === "ArrowDown") {
										event.preventDefault();
										setActive((index) => (index + 1) % options.length);
										return;
									}
									if (event.key === "ArrowUp") {
										event.preventDefault();
										setActive((index) => (index - 1 + options.length) % options.length);
										return;
									}
									if (event.key === "Enter" || event.key === "Tab") {
										event.preventDefault();
										pick(options[Math.min(active, options.length - 1)]!);
										return;
									}
									if (event.key === "Escape") {
										event.preventDefault();
										event.stopPropagation();
										setSuggest(null);
										return;
									}
								}
								if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
									event.preventDefault();
									submit();
								}
							}}
							placeholder={canAdd ? "Add a note for the team… Type @ to notify someone" : `This conversation has ${THREAD_NOTES_MAX} notes`}
							aria-label="New internal note"
							aria-autocomplete="list"
							aria-expanded={options.length > 0}
							maxLength={THREAD_NOTE_MAX_LENGTH}
							disabled={!canAdd || add.isPending}
							rows={3}
							className="w-full resize-y rounded-lg border bg-transparent px-2.5 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
						/>
						{options.length > 0 && (
							<div role="listbox" aria-label="Mention a teammate" className="max-h-40 overflow-y-auto rounded-lg border bg-popover p-1 shadow-sm">
								{options.map((candidate, index) => (
									<button
										key={candidate.email}
										type="button"
										role="option"
										aria-selected={index === active}
										onMouseDown={(event) => event.preventDefault()}
										onClick={() => pick(candidate)}
										className={cn(
											"flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm",
											index === active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
										)}
									>
										<span className="font-medium">{candidate.short}</span>
										<span className="truncate text-xs text-muted-foreground">{candidate.email}</span>
									</button>
								))}
							</div>
						)}
						<div className="flex items-center justify-between gap-2">
							<span className="text-[11px] text-muted-foreground">
								{body.length > 0 ? `${body.length}/${THREAD_NOTE_MAX_LENGTH}` : "⌘↵ to add"}
								{mentioned.length > 0 && ` · ${mentioned.length} notified`}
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
