import type { Editor } from "@tiptap/react";
import { Archive, AlertCircle, CalendarClock, ChevronDown, Ellipsis, Eye, Loader2, Maximize2, Minimize2, Minus, Paperclip, Trash2, Type, Users, X } from "lucide-react";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { isValidAddress } from "../../../../shared/address";
import type { AttachmentInfo, CreateDraftRequest, DraftDetail, DraftFields, EmailAddress, MailboxAccess, MailMerge, SendResult } from "../../../../shared/api";
import { SEND_LIMITS } from "../../../../shared/api";
import { Button } from "~/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "~/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Skeleton } from "~/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import { useMediaQuery } from "~/hooks/use-media-query";
import { ApiRequestError, attachmentUrl } from "~/lib/api";
import { invalidAddresses, initialBody, mentionsAttachment, splitDraftHtml } from "~/lib/compose";
import { type ComposeWindow, draftsApi, type GeneratedAttachment, useComposer, useComposeStore } from "~/lib/compose-store";
import { Actions, useMailActions } from "~/lib/actions";
import { renderEmailHtml } from "~/lib/email-html";
import { useExtensionReady, useReadyExtensions, useTrackingSettings } from "~/lib/extensions";
import { formatSize } from "~/lib/format";
import { presetTime, snoozeLabel } from "~/lib/snooze";
import { schedulePresets } from "~/lib/schedule";
import { announceDraftSent, announceDraftUnsent } from "~/components/extensions/events";
import { composerActions } from "~/components/extensions/registry";
import { ToolbarButton } from "~/components/mail/ToolbarButton";
import { cn } from "~/lib/utils";
import { RenderBoundary } from "~/components/mail/EmailBody";
import { FormattingToolbar, RichEditor } from "./RichEditor";
import { RecipientInput, type RecipientInputHandle } from "./RecipientInput";

import { SchedulePicker } from "./SchedulePicker";
import { MailMergeDialog } from "./MailMergeDialog";

/** Bottom-right stack of compose windows for the open mailbox. */
export function ComposeDock({ mailbox }: { mailbox: MailboxAccess }) {
	const all = useComposeStore((s) => s.windows);
	const windows = all.filter((w) => w.mailboxId === mailbox.id);
	if (!windows.length) return null;
	return (
		<div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex flex-row-reverse items-end gap-3 md:px-4">
			{windows.map((w) => (
				<ComposeFrame key={w.key} win={w} mailbox={mailbox} />
			))}
		</div>
	);
}

/** What the form starts with, from a seed (new window) or a saved draft. */
interface Initial {
	to: EmailAddress[];
	cc: EmailAddress[];
	bcc: EmailAddress[];
	subject: string;
	body: string;
	quote: string | null;
	/** The address the message goes out from. */
	from: string;
	/** Signatures by address, for a window opened on a new message. */
	signatures?: Record<string, string>;
	/** Files the app generated for the first save (an iCalendar reply). */
	generatedAttachments?: GeneratedAttachment[];
	parent?: CreateDraftRequest["parent"];
	attachments: AttachmentInfo[];
	/** The attachments are a forward's originals, not yet copied into a draft. */
	inherited: boolean;
	sendError: string | null;
	trackOpens: boolean;
	/** The saved draft's version, or 0 before it exists. */
	version: number;
}

function fromDraft(d: DraftDetail): Initial {
	const { body, quote } = splitDraftHtml(d.html);
	return { ...d, body, quote, attachments: d.attachments, inherited: false, sendError: d.sendError };
}

function ComposeFrame({ win, mailbox }: { win: ComposeWindow; mailbox: MailboxAccess }) {
	const { update, close } = useComposeStore.getState();
	const desktop = useMediaQuery("(min-width: 768px)");
	const sectionRef = useRef<HTMLElement | null>(null);
	const restoreFocus = useRef<HTMLElement | null>(null);
	const [initial, setInitial] = useState<Initial | null>(() =>
		win.seed
			? {
					...win.seed,
					from: win.seed.from ?? mailbox.address,
					attachments: win.seed.inheritedAttachments,
					inherited: win.seed.inheritedAttachments.length > 0,
					sendError: null,
					trackOpens: false,
					version: 0,
				}
			: null,
	);

	// The window behaves like a modal for the keyboard: focus stays inside while
	// it is open, and returns to the control that opened it when it closes.
	useEffect(() => {
		restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		return () => {
			if (restoreFocus.current?.isConnected) restoreFocus.current.focus();
		};
	}, []);

	useEffect(() => {
		if (!initial || win.minimized) return;
		const section = sectionRef.current;
		if (!section || section.contains(document.activeElement)) return;
		const target = section.querySelector<HTMLElement>('[contenteditable="true"]') ?? section;
		target.focus();
	}, [initial, win.minimized]);

	// A minimized window cannot hold focus inside its hidden form.
	useEffect(() => {
		if (!win.minimized) return;
		const section = sectionRef.current;
		if (section && section.contains(document.activeElement)) section.focus();
	}, [win.minimized]);

	const trapFocus = (event: React.KeyboardEvent<HTMLElement>) => {
		if (event.key !== "Tab" || win.minimized) return;
		// A dialog opened by the form is portaled; Radix traps focus there itself.
		if (document.activeElement?.closest('[data-slot="dialog-content"]')) return;
		const section = sectionRef.current;
		if (!section) return;
		const items = [
			...section.querySelectorAll<HTMLElement>(
				'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])',
			),
		].filter((element) => element.offsetParent !== null);
		if (!items.length) return;
		const first = items[0]!;
		const last = items.at(-1)!;
		const active = document.activeElement;
		if (event.shiftKey) {
			if (active === first || !section.contains(active)) {
				event.preventDefault();
				last.focus();
			}
		} else if (active === last || !section.contains(active)) {
			event.preventDefault();
			first.focus();
		}
	};


	useEffect(() => {
		if (initial || !win.draftId) return;
		let cancelled = false;
		draftsApi.get(mailbox.id, win.draftId).then(
			async (d) => {
				if (cancelled) return;
				if (d.scheduled) {
					// Editing a scheduled message cancels the schedule, as in Gmail.
					d = await draftsApi.cancelSend(mailbox.id, d.id);
					if (cancelled) return;
					toast("Schedule cancelled. The message is a draft again.");
				} else if (d.sendAt !== null) {
					toast("This message is being sent.");
					close(win.key);
					return;
				}
				setInitial(fromDraft(d));
				update(win.key, { title: d.subject || "New Message" });
			},
			(err: Error) => {
				if (cancelled) return;
				toast.error(`Couldn't open the draft: ${err.message}`);
				close(win.key);
			},
		);
		return () => {
			cancelled = true;
		};
	}, [initial, win.draftId, win.key, mailbox.id, update, close]);

	const maximized = win.maximized && !win.minimized;
	const fullscreen = !desktop && !win.minimized;

	return (
		<>
			{maximized && desktop && (
				<div className="pointer-events-auto fixed inset-0 z-40 bg-black/40" onClick={() => update(win.key, { maximized: false })} aria-hidden />
			)}
			<section
				ref={sectionRef}
				role="dialog"
				aria-modal={win.minimized ? undefined : true}
				aria-label={win.title || "New Message"}
				tabIndex={-1}
				onKeyDown={trapFocus}
				className={cn(
					"pointer-events-auto flex flex-col overflow-hidden bg-background shadow-[0_8px_10px_1px_rgba(0,0,0,.14),0_3px_14px_2px_rgba(0,0,0,.12)]",
					fullscreen
						? "fixed inset-0 z-50"
						: maximized
							? "fixed top-1/2 left-1/2 z-50 h-[90svh] w-[min(1100px,92vw)] -translate-x-1/2 -translate-y-1/2 rounded-lg"
							: win.minimized
								? "w-[min(270px,100vw)] rounded-t-lg"
								: "h-[min(560px,calc(100svh-72px))] w-[min(540px,100vw)] rounded-t-lg",
				)}
			>
				<header
					className="flex h-10 shrink-0 cursor-pointer items-center gap-1 bg-mail-canvas pr-1.5 pl-4 text-sm font-medium"
					onClick={() => update(win.key, { minimized: !win.minimized })}
				>
					<span className="flex-1 truncate">{win.title || "New Message"}</span>
					<HeaderButton label={win.minimized ? "Restore" : "Minimize"} onClick={() => update(win.key, { minimized: !win.minimized })}>
						<Minus />
					</HeaderButton>
					{desktop && (
						<HeaderButton
							label={maximized ? "Exit full screen" : "Full screen"}
							onClick={() => update(win.key, { maximized: !maximized, minimized: false })}
						>
							{maximized ? <Minimize2 /> : <Maximize2 />}
						</HeaderButton>
					)}
					<HeaderButton label="Save & close" onClick={() => close(win.key)}>
						<X />
					</HeaderButton>
				</header>
				{initial ? (
					<div className={cn("flex min-h-0 flex-1 flex-col", win.minimized && "hidden")}>
						<ComposeForm win={win} mailbox={mailbox} initial={initial} />
					</div>
				) : (
					!win.minimized && (
						<div className="space-y-3 p-4" aria-busy>
							<Skeleton className="h-6 w-2/3" />
							<Skeleton className="h-6 w-1/2" />
							<Skeleton className="h-32 w-full" />
						</div>
					)
				)}
			</section>
		</>
	);
}

function HeaderButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					aria-label={label}
					className="rounded-sm hover:bg-foreground/10 [&_svg]:size-4"
					onClick={(e) => {
						e.stopPropagation();
						onClick();
					}}
				>
					{children}
				</Button>
			</TooltipTrigger>
			<TooltipContent>{label}</TooltipContent>
		</Tooltip>
	);
}

const AUTOSAVE_MS = 1500;

function ComposeForm({ win, mailbox, initial }: { win: ComposeWindow; mailbox: MailboxAccess; initial: Initial }) {
	const { update, close } = useComposeStore.getState();
	const composer = useComposer(mailbox);
	const { modify } = useMailActions(mailbox.id);
	const navigate = useNavigate();

	const [to, setTo] = useState(initial.to);
	const [cc, setCc] = useState(initial.cc);
	const [bcc, setBcc] = useState(initial.bcc);
	const [from, setFrom] = useState(initial.from);
	const [showCc, setShowCc] = useState(initial.cc.length > 0);
	const [showBcc, setShowBcc] = useState(initial.bcc.length > 0);
	const [subject, setSubject] = useState(initial.subject);
	const [quote, setQuote] = useState<string | null>(initial.quote);
	const [attachments, setAttachments] = useState(initial.attachments);
	const [uploading, setUploading] = useState<{ key: string; name: string; size: number }[]>([]);
	const [showQuote, setShowQuote] = useState(initial.parent?.kind === "forward");
	const [showToolbar, setShowToolbar] = useState(true);
	const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error" | "conflict">(win.draftId ? "saved" : "idle");
	const [sending, setSending] = useState(false);
	const [picking, setPicking] = useState(false);
	/** A send waiting on "did you mean to attach something?". */
	const [reminder, setReminder] = useState<{ at?: number; archive: boolean; skipReminder: boolean } | null>(null);
	/** A send waiting on "send without a subject or text?". */
	const [emptyConfirm, setEmptyConfirm] = useState<{ at?: number; archive: boolean; skipReminder: boolean } | null>(null);
	/** The draft changed elsewhere; offer the three ways out instead of a dead end. */
	const [conflictOpen, setConflictOpen] = useState(false);
	const [resolving, setResolving] = useState(false);
	const [mergeTemplate, setMergeTemplate] = useState<{ subject: string; html: string; from: string } | null>(null);
	const [editor, setEditor] = useState<Editor | null>(null);
	const trackingReady = useExtensionReady("tracking");
	const ready = useReadyExtensions();
	const actions = composerActions(ready);
	const [openAction, setOpenAction] = useState<string | null>(null);
	const open = actions.find((a) => a.id === openAction);
	const { data: trackingSettings, isError: trackingSettingsFailed } = useTrackingSettings(trackingReady);
	const [trackOpens, setTrackOpens] = useState(initial.trackOpens);
	// Saves can run after unmount (closing saves), so they read the editor through a ref.
	const editorRef = useRef<Editor | null>(null);

	const draftId = useRef(win.draftId);
	const version = useRef(initial.version);
	/** A 409 stopped autosave until the person chooses how to resolve it. */
	const conflict = useRef(false);
	// Whether the window opened on a saved draft. Autosave gives a new message a
	// draftId later, which must not turn it into "keep the saved choice" mid-compose.
	const openedAsDraft = useRef(Boolean(win.draftId));
	const dirty = useRef(false);
	const bodyTouched = useRef(false);
	const swappingSignature = useRef(false);
	const applyingRemote = useRef(false);
	const inherited = useRef(initial.inherited);
	const generated = useRef<GeneratedAttachment[]>(initial.generatedAttachments ?? []);
	const queue = useRef<Promise<unknown>>(Promise.resolve());
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const latest = useRef({ to, cc, bcc, from, subject, trackOpens: initial.trackOpens });
	const trackTouched = useRef(false);
	const toRef = useRef<RecipientInputHandle>(null);
	const ccRef = useRef<RecipientInputHandle>(null);
	const bccRef = useRef<RecipientInputHandle>(null);
	const fileRef = useRef<HTMLInputElement>(null);

	// A new message knows its tracking default only after the settings arrive; until
	// then the switch is disabled rather than showing an unknown value as "off".
	// A draft opened from the list already has its saved choice, and a failed lookup
	// falls back to an enabled switch so the person can still choose.
	const trackingDefaultKnown = openedAsDraft.current || trackingSettings !== undefined || trackingSettingsFailed;

	const fields = (): DraftFields => {
		const valid = (list: EmailAddress[]) => list.filter((a) => isValidAddress(a.address));
		const { to, cc, bcc, subject, trackOpens, from } = latest.current;
		return { to: valid(to), cc: valid(cc), bcc: valid(bcc), subject, trackOpens, from, html: (editorRef.current?.getHTML() ?? initial.body) + (quote ?? "") };
	};

	// A new message follows "Track new messages by default"; a draft opened from the
	// list keeps its saved choice. Once the user touches the switch, later fetches
	// leave it alone. The draft may not exist yet when the setting arrives, and the
	// one autosave creates in the meantime must not count as a saved choice.
	useEffect(() => {
		if (trackTouched.current) return;
		// A saved draft keeps its choice. A new message starts tracked when either this
		// mailbox's domain is configured to track by default or the person chose it globally.
		const next = openedAsDraft.current
			? initial.trackOpens
			: Boolean(trackingReady && (mailbox.trackingByDefault || trackingSettings?.trackByDefault));
		if (next === latest.current.trackOpens) return;
		latest.current = { ...latest.current, trackOpens: next };
		setTrackOpens(next);
		// If autosave already saved the draft with the old value, save the new one too.
		if (draftId.current) changed();
	}, [initial.trackOpens, mailbox.trackingByDefault, trackingReady, trackingSettings?.trackByDefault]);

	const toggleTracking = () => {
		trackTouched.current = true;
		const next = !latest.current.trackOpens;
		latest.current = { ...latest.current, trackOpens: next };
		setTrackOpens(next);
		changed();
	};

	/** Saves the draft (creating it the first time). Saves run one after another. */
	const persist = (force = false): Promise<string> => {
		const run = async () => {
			// Autosave waits while the person resolves a conflict; sending also
			// stops at the dialog instead of sending the server's older copy.
			if (conflict.current) return draftId.current!;
			if (!force && !dirty.current && draftId.current) return draftId.current;
			dirty.current = false;
			setStatus("saving");
			try {
				if (!draftId.current) {
					const draft = await draftsApi.create(mailbox.id, { ...fields(), parent: initial.parent });
					draftId.current = draft.id;
					version.current = draft.version;
					update(win.key, { draftId: draft.id });
					if (inherited.current) {
						inherited.current = false;
						setAttachments(draft.attachments);
					}
				} else {
					const draft = await draftsApi.update(mailbox.id, draftId.current, { ...fields(), version: version.current });
					version.current = draft.version;
				}
				// Generated files (an iCalendar reply) ride along with the first save.
				const created = draftId.current;
				if (created && generated.current.length) {
					while (generated.current.length) {
						const file = generated.current[0]!;
						const uploaded = await draftsApi.upload(
							mailbox.id,
							created,
							new File([file.content], file.filename, { type: file.mimeType }),
						);
						generated.current = generated.current.slice(1);
						setAttachments((previous) => [...previous, uploaded]);
					}
				}
				setStatus("saved");
				return draftId.current;
			} catch (err) {
				dirty.current = true;
				if (err instanceof ApiRequestError && err.status === 409) {
					conflict.current = true;
					setStatus("conflict");
					setConflictOpen(true);
				} else {
					setStatus("error");
				}
				throw err;
			}
		};
		const p = queue.current.then(run, run);
		queue.current = p.catch(() => {});
		return p;
	};

	const changed = () => {
		dirty.current = true;
		// A conflict keeps its status (and the Resolve button) until it is settled.
		setStatus((s) => (s === "saving" || s === "conflict" ? s : "idle"));
		clearTimeout(timer.current);
		timer.current = setTimeout(() => persist().catch(() => {}), AUTOSAVE_MS);
	};

	const setField = <K extends keyof typeof latest.current>(key: K, setter: (v: (typeof latest.current)[K]) => void) => (v: (typeof latest.current)[K]) => {
		latest.current = { ...latest.current, [key]: v };
		setter(v);
		changed();
	};

	// Switching From in an untouched new message follows that alias's signature,
	// as in Gmail. Once there is text to protect, the body is left alone.
	const changeFrom = (next: string) => {
		const swap = !openedAsDraft.current && !bodyTouched.current && initial.signatures?.[next] !== undefined;
		setField("from", setFrom)(next);
		if (!swap || !editorRef.current) return;
		swappingSignature.current = true;
		editorRef.current.commands.setContent(initialBody(initial.signatures![next]!));
		swappingSignature.current = false;
		bodyTouched.current = false;
	};

	// Closing the window (or it being pushed out by a newer one) saves pending edits.
	useEffect(
		() => () => {
			clearTimeout(timer.current);
			if (dirty.current) persist().catch((err: Error) => toast.error(`Couldn't save the draft: ${err.message}`));
		},
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[],
	);

	const discard = async () => {
		clearTimeout(timer.current);
		dirty.current = false;
		close(win.key);
		await queue.current;
		if (draftId.current) {
			try {
				await draftsApi.discard(mailbox.id, draftId.current);
			} catch (err) {
				toast.error(`Couldn't discard the draft: ${(err as Error).message}`);
				return;
			}
		}
		toast("Draft discarded.");
	};

	/** Replaces the form with the newest saved draft. Local attachments stay listed. */
	const loadLatestDraft = async () => {
		if (!draftId.current) return;
		setResolving(true);
		try {
			const latestDraft = await draftsApi.get(mailbox.id, draftId.current);
			version.current = latestDraft.version;
			latest.current = {
				to: latestDraft.to,
				cc: latestDraft.cc,
				bcc: latestDraft.bcc,
				from: latestDraft.from,
				subject: latestDraft.subject,
				trackOpens: latestDraft.trackOpens,
			};
			setTo(latestDraft.to);
			setCc(latestDraft.cc);
			setBcc(latestDraft.bcc);
			setShowCc(latestDraft.cc.length > 0);
			setShowBcc(latestDraft.bcc.length > 0);
			setFrom(latestDraft.from);
			setSubject(latestDraft.subject);
			setTrackOpens(latestDraft.trackOpens);
			update(win.key, { title: latestDraft.subject || "New Message" });
			const parts = splitDraftHtml(latestDraft.html);
			setQuote(parts.quote);
			if (editorRef.current) {
				// The editor's own change event must not schedule another save.
				applyingRemote.current = true;
				try {
					editorRef.current.commands.setContent(parts.body);
				} finally {
					applyingRemote.current = false;
				}
			}
			setAttachments((current) => {
				const seen = new Set(latestDraft.attachments.map((a) => a.id));
				return [...latestDraft.attachments, ...current.filter((a) => !seen.has(a.id))];
			});
			inherited.current = false;
			conflict.current = false;
			dirty.current = false;
			setStatus("saved");
			setConflictOpen(false);
			toast("Loaded the latest version of the draft.");
		} catch (err) {
			toast.error(`Couldn't load the latest draft: ${(err as Error).message}`);
		} finally {
			setResolving(false);
		}
	};

	/** Overwrites the newest saved draft with what is in this window. */
	const keepLocalCopy = async () => {
		if (!draftId.current) return;
		setResolving(true);
		try {
			// Take the current version so the next save is accepted, then write
			// the local fields and attachments over it.
			const latestDraft = await draftsApi.get(mailbox.id, draftId.current);
			version.current = latestDraft.version;
			conflict.current = false;
			dirty.current = true;
			setConflictOpen(false);
			await persist(true);
			toast("Your copy replaced the latest version of the draft.");
		} catch (err) {
			toast.error(`Couldn't save your copy: ${(err as Error).message}`);
		} finally {
			setResolving(false);
		}
	};

	const send = async (at?: number, options: { archive?: boolean; skipReminder?: boolean; skipEmptyCheck?: boolean } = {}) => {
		if (sending) return;
		// The server copy is newer than this window: let the person choose first.
		if (conflict.current) {
			setConflictOpen(true);
			return;
		}
		const lists = {
			to: toRef.current?.commit() ?? to,
			cc: ccRef.current?.commit() ?? cc,
			bcc: bccRef.current?.commit() ?? bcc,
		};
		latest.current = { ...latest.current, ...lists };
		const everyone = [...lists.to, ...lists.cc, ...lists.bcc];
		if (!everyone.length) {
			toast.error("Please specify at least one recipient.");
			toRef.current?.focus();
			return;
		}
		const bad = invalidAddresses(everyone);
		if (bad.length) {
			toast.error(`The address "${bad[0]!.address}" wasn't recognised. Please make sure that all addresses are properly formed.`);
			return;
		}
		if (everyone.length > SEND_LIMITS.recipients) {
			toast.error(`A message can have at most ${SEND_LIMITS.recipients} recipients.`);
			return;
		}
		if (uploading.length) {
			toast.error("Wait for attachments to finish uploading.");
			return;
		}
		const bodyText = editor?.getText().trim() ?? "";
		if (!options.skipEmptyCheck && !subject.trim() && !bodyText) {
			setEmptyConfirm({ at, archive: !!options.archive, skipReminder: !!options.skipReminder });
			return;
		}
		// Quoted mail is kept out of the editor text, so only what the person wrote is checked.
		if (
			!options.skipReminder &&
			!attachments.length &&
			!uploading.length &&
			!generated.current.length &&
			mentionsAttachment(`${subject}\n${bodyText}`)
		) {
			setReminder({ at, archive: !!options.archive, skipReminder: true });
			return;
		}

		setSending(true);
		clearTimeout(timer.current);
		try {
			const id = await persist(true);
			const result = await draftsApi.send(mailbox.id, id, at);
			dirty.current = false;
			const archived = options.archive && result.status === "sent" ? await modify([result.threadId], Actions.archive) : false;
			// Extensions that follow sends (follow-ups) hear about it before the window goes.
			await announceDraftSent({
				mailboxId: mailbox.id,
				composerId: win.key,
				draftId: result.draftId,
				threadId: result.threadId,
				sendAt: result.sendAt,
				scheduled: result.status === "scheduled",
			});
			close(win.key);
			announceSent(result, archived);
			if (latest.current.trackOpens && result.tracking === "off") {
				toast("Sent without tracking. Turn on Open Tracking in Extensions to track opens and clicks.");
			}
		} catch (err) {
			toast.error((err as Error).message);
			setSending(false);
		}
	};

	const startMerge = async (merge: MailMerge) => {
		clearTimeout(timer.current);
		dirty.current = false;
		close(win.key);
		await queue.current;
		if (draftId.current) await draftsApi.discard(mailbox.id, draftId.current).catch(() => {});
		const done = merge.status !== "running";
		toast(
			done
				? `Mail merge sent ${merge.sent} ${merge.sent === 1 ? "message" : "messages"}.`
				: `Mail merge started: ${merge.sent} of ${merge.total} sent. The rest are going out a few at a time.`,
			{
				action: {
					label: done ? "View sent" : "View scheduled",
					onClick: () => navigate(`/mail/${mailbox.id}/${done ? "sent" : "scheduled"}`),
				},
				duration: 10_000,
			},
		);
	};

	const announceSent = (result: SendResult, archived = false) => {		const view = {
			label: "View message",
			onClick: () => navigate(`/mail/${mailbox.id}/${result.status === "scheduled" ? "scheduled" : "sent"}/${result.threadId}`),
		};
		const undo = {
			label: "Undo",
			onClick: async () => {
				try {
					const draft = await draftsApi.cancelSend(mailbox.id, result.draftId);
					composer.openDraft(draft.id, draft.subject || "New Message");
					await announceDraftUnsent({ mailboxId: mailbox.id, draftId: result.draftId });
					toast(result.status === "scheduled" ? "Schedule cancelled." : "Sending undone.");
				} catch (err) {
					toast.error((err as Error).message);
				}
			},
		};
		if (result.status === "sent") {
			toast(archived ? "Message sent and archived." : "Message sent.", { action: view });
			return;
		}
		if (result.status === "scheduled") {
			toast(`Message scheduled for ${snoozeLabel(result.sendAt)}.`, { action: undo, cancel: view, duration: 8000 });
			return;
		}
		toast("Message sent.", {
			duration: Math.max(4000, result.sendAt - Date.now()),
			action: undo,
			cancel: view,
		});
	};

	const addFiles = async (files: File[]) => {
		const used = attachments.reduce((n, a) => n + a.size, 0) + uploading.reduce((n, u) => n + u.size, 0);
		let budget = SEND_LIMITS.messageBytes - used;
		for (const file of files) {
			if (file.size > budget) {
				toast.error(`"${file.name}" is too large: attachments can add up to at most 25 MB.`);
				continue;
			}
			budget -= file.size;
			const key = crypto.randomUUID();
			setUploading((u) => [...u, { key, name: file.name, size: file.size }]);
			try {
				const id = draftId.current ?? (await persist(true));
				const info = await draftsApi.upload(mailbox.id, id, file);
				setAttachments((a) => [...a, info]);
			} catch (err) {
				toast.error(`Couldn't attach "${file.name}": ${(err as Error).message}`);
			} finally {
				setUploading((u) => u.filter((x) => x.key !== key));
			}
		}
	};

	const uploadInlineImage = async (file: File): Promise<string | null> => {
		if (!file.type.startsWith("image/")) {
			toast.error("Choose an image file.");
			return null;
		}
		if (file.size > 5 * 1024 * 1024) {
			toast.error("Inline images can be at most 5 MB.");
			return null;
		}
		try {
			const id = draftId.current ?? (await persist(true));
			const info = await draftsApi.uploadInline(mailbox.id, id, file);
			if (!info.contentId) {
				toast.error("The image could not be marked inline.");
				return null;
			}
			setAttachments((a) => [...a, info]);
			return `cid:${info.contentId}`;
		} catch (err) {
			toast.error(`Couldn't insert "${file.name}": ${(err as Error).message}`);
			return null;
		}
	};

	const removeAttachment = async (a: AttachmentInfo) => {
		try {
			let target = a;
			if (inherited.current) {
				// A forward's attachments are copied into the draft when it's created; find the copy.
				const index = attachments.indexOf(a);
				const id = await persist(true);
				const draft = await draftsApi.get(mailbox.id, id);
				setAttachments(draft.attachments);
				target = draft.attachments[index] ?? a;
			}
			await draftsApi.removeAttachment(mailbox.id, draftId.current!, target.id);
			setAttachments((list) => list.filter((x) => x.id !== target.id));
		} catch (err) {
			toast.error(`Couldn't remove "${a.filename}": ${(err as Error).message}`);
		}
	};

	const visibleAttachments = attachments.filter((a) => a.disposition === "attachment");
	const statusText = {
		idle: "",
		saving: "Saving…",
		saved: "Draft saved",
		error: "Couldn't save",
		conflict: "Draft changed elsewhere",
	}[status];

	return (
		<div
			className="flex min-h-0 flex-1 flex-col"
			onKeyDown={(e) => {
				if (e.key === "Escape" && !e.defaultPrevented && !conflictOpen && !emptyConfirm && !reminder) {
					e.preventDefault();
					close(win.key);
				} else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
					e.preventDefault();
					void send();
				}
			}}
			onDragOver={(e) => {
				if (e.dataTransfer.types.includes("Files")) e.preventDefault();
			}}
			onDrop={(e) => {
				if (!e.dataTransfer.files.length) return;
				e.preventDefault();
				void addFiles([...e.dataTransfer.files]);
			}}
		>
			{initial.sendError && (
				<div role="alert" className="flex items-start gap-2 border-b bg-destructive/10 px-4 py-2 text-sm text-destructive">
					<AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
					<span>Not sent: {initial.sendError}</span>
				</div>
			)}
			<div className="flex h-9 items-center border-b px-4 text-sm">
				<span className="w-14 shrink-0 text-muted-foreground">From</span>
				{mailbox.aliases.length > 0 ? (
					<select
						aria-label="From address"
						className="h-8 min-w-0 max-w-full flex-1 truncate rounded-md border bg-transparent px-1 text-sm outline-none"
						value={from}
						onChange={(e) => changeFrom(e.target.value)}
					>
						{[mailbox.address, ...mailbox.aliases].map((address) => (
							<option key={address} value={address}>
								{`${(address === mailbox.address ? mailbox.displayName : mailbox.aliasNames?.[address]) || mailbox.displayName} <${address}>`}
							</option>
						))}
					</select>
				) : (
					<span className="truncate">
						{mailbox.displayName} &lt;{mailbox.address}&gt;
					</span>
				)}
			</div>
			<RecipientInput
				ref={toRef}
				label="To"
				mailboxId={mailbox.id}
				value={to}
				onChange={setField("to", setTo)}
				autoFocus={!initial.to.length && !initial.parent}
				trailing={
					<div className="flex shrink-0 gap-1 py-2 text-sm text-muted-foreground">
						{!showCc && (
							<button type="button" className="hover:underline" onClick={() => setShowCc(true)}>
								Cc
							</button>
						)}
						{!showBcc && (
							<button type="button" className="hover:underline" onClick={() => setShowBcc(true)}>
								Bcc
							</button>
						)}
					</div>
				}
			/>
			{showCc && <RecipientInput ref={ccRef} label="Cc" mailboxId={mailbox.id} value={cc} onChange={setField("cc", setCc)} autoFocus={!initial.cc.length} />}
			{showBcc && <RecipientInput ref={bccRef} label="Bcc" mailboxId={mailbox.id} value={bcc} onChange={setField("bcc", setBcc)} autoFocus={!initial.bcc.length} />}
			<input
				aria-label="Subject"
				placeholder="Subject"
				maxLength={SEND_LIMITS.subjectChars}
				className="h-10 shrink-0 border-b bg-transparent px-4 text-sm outline-none placeholder:text-muted-foreground"
				value={subject}
				onChange={(e) => {
					setField("subject", setSubject)(e.target.value);
					update(win.key, { title: e.target.value || "New Message" });
				}}
			/>

			<div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
				<RichEditor
					initialHtml={initial.body}
					autoFocus={!!initial.parent && initial.to.length > 0}
					onReady={(e) => {
						editorRef.current = e;
						setEditor(e);
					}}
					onChange={() => {
						if (applyingRemote.current) return;
						if (!swappingSignature.current) bodyTouched.current = true;
						changed();
					}}
					onSubmit={() => void send()}
					className="min-h-24 flex-none overflow-visible"
				/>
				{quote && (
					<div className="px-4 pb-2">
						<Button
							variant="secondary"
							size="xs"
							className="h-3 rounded-full px-1.5"
							onClick={() => setShowQuote((v) => !v)}
							aria-label={showQuote ? "Hide trimmed content" : "Show trimmed content"}
							aria-expanded={showQuote}
						>
							<Ellipsis className="size-4" />
						</Button>
						{showQuote && (
							<RenderBoundary fallback={null}>
								<QuotePreview html={quote} mailboxId={mailbox.id} draftId={draftId.current} attachments={attachments} />
							</RenderBoundary>
						)}
					</div>
				)}
				{(visibleAttachments.length > 0 || uploading.length > 0) && (
					<ul className="flex flex-col gap-1 px-4 pb-2" aria-label="Attachments">
						{visibleAttachments.map((a) => (
							<li key={a.id} className="flex items-center gap-2 rounded-sm bg-muted/60 px-2.5 py-1 text-sm">
								<Paperclip className="size-3.5 text-muted-foreground" aria-hidden />
								<span className="min-w-0 flex-1 truncate font-medium text-primary">{a.filename}</span>
								<span className="text-xs text-muted-foreground">({formatSize(a.size)})</span>
								<button
									type="button"
									className="rounded-full p-0.5 hover:bg-foreground/10"
									aria-label={`Remove attachment ${a.filename}`}
									onClick={() => void removeAttachment(a)}
								>
									<X className="size-3.5" />
								</button>
							</li>
						))}
						{uploading.map((u) => (
							<li key={u.key} className="flex items-center gap-2 rounded-sm bg-muted/60 px-2.5 py-1 text-sm">
								<Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-hidden />
								<span className="min-w-0 flex-1 truncate">{u.name}</span>
								<span className="text-xs text-muted-foreground">Uploading…</span>
							</li>
						))}
					</ul>
				)}
			</div>

			{open && editor && (
				<Suspense fallback={null}>
					<open.Panel
						editor={editor}
						mailboxId={mailbox.id}
						composerId={win.key}
						parentMessageId={initial.parent?.messageId}
						subject={subject}
						to={[...to, ...cc]}
						onClose={() => setOpenAction(null)}
						onSubject={setSubject}
					/>
				</Suspense>
			)}
			{showToolbar && <FormattingToolbar editor={editor} onUploadImage={uploadInlineImage} />}
			<footer className="flex shrink-0 items-center gap-1 px-3 pt-1 pb-3">
				<div className="flex items-center overflow-hidden rounded-full bg-primary text-primary-foreground">
					<Button className="h-9 rounded-none px-6 font-medium hover:bg-primary/90" onClick={() => void send()} disabled={sending}>
						{sending && <Loader2 className="animate-spin" aria-hidden />}
						Send
					</Button>
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button
								className="h-9 rounded-none border-l border-primary-foreground/25 px-1.5 hover:bg-primary/90"
								disabled={sending}
								aria-label="Schedule send"
							>
								<ChevronDown className="size-4" />
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="start" className="w-64">
							<DropdownMenuLabel>Schedule send</DropdownMenuLabel>
							{schedulePresets().map((p) => (
								<DropdownMenuItem key={p.label} onSelect={() => void send(p.at.getTime())}>
									<span className="flex-1">{p.label}</span>
									<span className="text-xs text-muted-foreground">{presetTime(p.at)}</span>
								</DropdownMenuItem>
							))}
							<DropdownMenuSeparator />
							<DropdownMenuItem onSelect={() => setPicking(true)}>
								<CalendarClock className="size-4" /> Pick date &amp; time
							</DropdownMenuItem>
							<DropdownMenuSeparator />
							<DropdownMenuItem onSelect={() => void send(undefined, { archive: true })}>
								<Archive className="size-4" /> Send and archive
							</DropdownMenuItem>
							<DropdownMenuSeparator />
							<DropdownMenuItem
								disabled={!editor}
								onSelect={() => {
									if (editor) setMergeTemplate({ subject, html: editor.getHTML(), from });
								}}
							>
								<Users className="size-4" /> Mail merge…
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</div>
				<ToolbarButton label="Formatting options" pressed={showToolbar} onClick={() => setShowToolbar((v) => !v)}>
					<Type />
				</ToolbarButton>
				{trackingReady && (
					<ToolbarButton
						label={trackOpens ? "Tracking opens and clicks" : "Track opens and clicks"}
						pressed={trackOpens}
						disabled={!trackingDefaultKnown}
						onClick={toggleTracking}
					>
						<Eye className={trackOpens ? "text-emerald-600 dark:text-emerald-400" : undefined} />
					</ToolbarButton>
				)}
				<ToolbarButton label="Attach files" onClick={() => fileRef.current?.click()}>
					<Paperclip />
				</ToolbarButton>
				{actions.map((a) => (
					<ToolbarButton key={a.id} label={a.label} pressed={openAction === a.id} onClick={() => setOpenAction((v) => (v === a.id ? null : a.id))}>
						<a.icon className={a.iconClassName} />
					</ToolbarButton>
				))}
				<input
					ref={fileRef}
					type="file"
					multiple
					hidden
					onChange={(e) => {
						const files = [...(e.target.files ?? [])];
						e.target.value = "";
						void addFiles(files);
					}}
				/>
				<span className="ml-2 flex flex-1 items-center gap-2 truncate text-xs text-muted-foreground" aria-live="polite">
					{statusText}
					{status === "conflict" && (
						<Button
							type="button"
							variant="link"
							size="sm"
							className="h-auto shrink-0 p-0 text-xs"
							onClick={() => setConflictOpen(true)}
						>
							Resolve
						</Button>
					)}
				</span>
				<ToolbarButton label="Discard draft" onClick={() => void discard()}>
					<Trash2 />
				</ToolbarButton>
			</footer>
			<SchedulePicker open={picking} onOpenChange={setPicking} onSchedule={(at) => void send(at)} />
			{mergeTemplate && (
				<MailMergeDialog
					mailboxId={mailbox.id}
					open
					onOpenChange={(open) => {
						if (!open) setMergeTemplate(null);
					}}
					subject={mergeTemplate.subject}
					html={mergeTemplate.html}
					from={mergeTemplate.from}
					onStarted={(merge) => void startMerge(merge)}
				/>
			)}
			<Dialog
				open={!!reminder}
				onOpenChange={(open) => {
					if (!open) setReminder(null);
				}}
			>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>Send without an attachment?</DialogTitle>
						<DialogDescription>Your message mentions an attachment, but nothing is attached.</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button variant="ghost" onClick={() => setReminder(null)}>
							Keep editing
						</Button>
						<Button
							variant="outline"
							onClick={() => {
								setReminder(null);
								fileRef.current?.click();
							}}
						>
							Attach a file
						</Button>
						<Button
							onClick={() => {
								const pending = reminder;
								setReminder(null);
								if (pending) void send(pending.at, { archive: pending.archive, skipReminder: true });
							}}
						>
							Send anyway
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			<Dialog
				open={!!emptyConfirm}
				onOpenChange={(open) => {
					if (!open) setEmptyConfirm(null);
				}}
			>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>Send without a subject or text?</DialogTitle>
						<DialogDescription>This message has no subject and nothing written in the body.</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button variant="ghost" onClick={() => setEmptyConfirm(null)}>
							Keep editing
						</Button>
						<Button
							onClick={() => {
								const pending = emptyConfirm;
								setEmptyConfirm(null);
								if (pending)
									void send(pending.at, {
										archive: pending.archive,
										skipReminder: pending.skipReminder,
										skipEmptyCheck: true,
									});
							}}
						>
							Send anyway
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			<Dialog
				open={conflictOpen}
				onOpenChange={(open) => {
					if (!open) setConflictOpen(false);
				}}
			>
				<DialogContent className="sm:max-w-md" showCloseButton={false}>
					<DialogHeader>
						<DialogTitle>This draft changed elsewhere</DialogTitle>
						<DialogDescription>
							Another window saved a newer version. Choose which copy to keep. Attachments and generated files stay with this
							window either way.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button variant="ghost" onClick={() => setConflictOpen(false)} disabled={resolving}>
							Cancel
						</Button>
						<Button variant="outline" onClick={() => void loadLatestDraft()} disabled={resolving}>
							Load latest
						</Button>
						<Button onClick={() => void keepLocalCopy()} disabled={resolving}>
							{resolving ? "Saving…" : "Keep my copy"}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}

/** Read-only view of the quoted message, rendered as safely as any received mail. */
function QuotePreview({
	html,
	mailboxId,
	draftId,
	attachments,
}: {
	html: string;
	mailboxId: string;
	draftId: string | null;
	attachments: AttachmentInfo[];
}) {
	const [height, setHeight] = useState(120);
	const ref = useRef<HTMLIFrameElement>(null);
	const doc = useMemo(
		() =>
			renderEmailHtml(html, {
				attachments: draftId ? attachments : [],
				inlineImageUrl: (a) => attachmentUrl(mailboxId, draftId ?? "", a.id, true),
				showRemoteImages: false,
				showQuoted: true,
			}).document,
		[html, mailboxId, draftId, attachments],
	);
	return (
		<iframe
			ref={ref}
			title="Quoted message"
			srcDoc={doc}
			sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
			referrerPolicy="no-referrer"
			className="mt-2 w-full border-0 bg-white"
			style={{ height }}
			onLoad={() => {
				const h = ref.current?.contentDocument?.documentElement.scrollHeight;
				if (h) setHeight(Math.min(h, 2000));
			}}
		/>
	);
}
