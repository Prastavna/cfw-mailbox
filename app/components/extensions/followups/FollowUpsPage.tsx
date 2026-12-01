import { AlarmClock, Check, Clock, MailOpen } from "lucide-react";
import { useEffect } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import type { FollowUpStatus } from "../../../../shared/extensions";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { useCancelFollowUp, useFollowUpStatus, useSnoozeFollowUp } from "~/lib/extensions";
import type { MailboxContext } from "~/lib/mailbox-context";

const DAY_MS = 24 * 60 * 60 * 1000;

const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

/** "Due yesterday", "Due today", "Due Dec 4": a day is enough precision for a nudge. */
function dueLabel(dueAt: number, now: number): string {
	const days = Math.round((startOfDay(dueAt) - startOfDay(now)) / DAY_MS);
	if (days < -1) return `Due ${-days} days ago`;
	if (days === -1) return "Due yesterday";
	if (days === 0) return "Due today";
	if (days === 1) return "Due tomorrow";
	return `Due ${new Date(dueAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

/** The sidebar page: what you're waiting on, and what came back. */
export function FollowUpsPage({ mailbox }: MailboxContext) {
	const { data, isPending, isError } = useFollowUpStatus(mailbox.id);
	const cancel = useCancelFollowUp(mailbox.id);
	const snooze = useSnoozeFollowUp(mailbox.id);
	const now = Date.now();

	useEffect(() => {
		document.title = `Follow-ups - ${mailbox.address} - Mail`;
	}, [mailbox.address]);

	const rows = (data ?? []).slice().sort((a, b) => a.dueAt - b.dueAt);
	const waiting = rows.filter((r) => !r.replied);
	const due = waiting.filter((r) => r.dueAt <= now);
	const later = waiting.filter((r) => r.dueAt > now);
	const answered = rows.filter((r) => r.replied);

	const done = async (row: FollowUpStatus) => {
		try {
			await cancel.mutateAsync(row.id);
		} catch (err) {
			toast.error((err as Error).message);
		}
	};
	const remindLater = async (row: FollowUpStatus) => {
		try {
			await snooze.mutateAsync({ id: row.id, dueAt: now + 3 * DAY_MS });
			toast("We'll remind you in 3 days.");
		} catch (err) {
			toast.error((err as Error).message);
		}
	};
	const clearAnswered = async () => {
		try {
			// One at a time: each delete rewrites the stored list, so parallel ones race.
			for (const r of answered) await cancel.mutateAsync(r.id);
			toast("Answered reminders cleared.");
		} catch (err) {
			toast.error((err as Error).message);
		}
	};
	const row = (f: FollowUpStatus, extra?: React.ReactNode) => (
		<li key={f.id} className="flex items-start gap-3 px-4 py-3 hover:bg-mail-hover/60">
			<span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300">
				{f.subject === null ? <MailOpen className="size-4" aria-hidden /> : <AlarmClock className="size-4" aria-hidden />}
			</span>
			<div className="min-w-0 flex-1">
				{f.subject === null ? (
					<p className="truncate text-sm text-muted-foreground">This conversation was deleted</p>
				) : (
					<Link to={`/mail/${mailbox.id}/all/${f.threadId}`} className="truncate text-sm font-medium hover:underline">
						{f.subject || "(no subject)"}
					</Link>
				)}
				<p className="mt-0.5 text-xs text-muted-foreground">{extra}</p>
			</div>
			<div className="flex shrink-0 items-center gap-1">
				{f.subject !== null && !f.replied && (
					<Button variant="ghost" size="sm" className="rounded-full" onClick={() => void remindLater(f)} disabled={snooze.isPending}>
						<Clock className="size-3.5" aria-hidden /> 3 days
					</Button>
				)}
				<Button
					variant="ghost"
					size="sm"
					className="rounded-full"
					onClick={() => void done(f)}
					disabled={cancel.isPending}
					aria-label={`Mark ${f.subject || "this follow-up"} done`}
				>
					<Check className="size-4" aria-hidden /> Done
				</Button>
			</div>
		</li>
	);

	return (
		<div className="flex h-full flex-col">
			<div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
				<h1 className="mr-auto text-lg font-medium">
					Follow-ups {data && <span className="text-sm font-normal text-muted-foreground">({waiting.length})</span>}
				</h1>
				{answered.length > 0 && (
					<Button variant="ghost" onClick={() => void clearAnswered()} disabled={cancel.isPending}>
						Clear answered ({answered.length})
					</Button>
				)}
			</div>

			<div className="min-h-0 flex-1 overflow-y-auto">
				<p className="border-b px-4 py-2 text-xs text-muted-foreground">
					Set a reminder with Follow up in the composer. A reply cancels it; nothing is sent on your behalf.
				</p>

				{isPending ? (
					<div className="flex flex-col gap-2 p-4">
						<Skeleton className="h-14 w-full rounded-xl" />
						<Skeleton className="h-14 w-full rounded-xl" />
					</div>
				) : isError ? (
					<p className="p-6 text-center text-sm text-destructive">Couldn't load your follow-ups.</p>
				) : waiting.length === 0 && answered.length === 0 ? (
					<div className="p-10 text-center">
						<AlarmClock className="mx-auto mb-3 size-8 text-muted-foreground" aria-hidden />
						<p className="text-sm font-medium">Nothing to chase</p>
						<p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
							When you send something that needs an answer, press Follow up in the composer and pick a time.
						</p>
					</div>
				) : (
					<>
						{due.length > 0 && (
							<section aria-labelledby="followups-due">
								<h2 id="followups-due" className="px-4 pt-4 pb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
									Due
								</h2>
								<ul className="divide-y">{due.map((f) => row(f, dueLabel(f.dueAt, now)))}</ul>
							</section>
						)}
						{later.length > 0 && (
							<section aria-labelledby="followups-later">
								<h2 id="followups-later" className="px-4 pt-4 pb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
									Upcoming
								</h2>
								<ul className="divide-y">{later.map((f) => row(f, dueLabel(f.dueAt, now)))}</ul>
							</section>
						)}
						{answered.length > 0 && (
							<section aria-labelledby="followups-answered">
								<h2 id="followups-answered" className="px-4 pt-4 pb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
									Answered
								</h2>
								<ul className="divide-y">{answered.map((f) => row(f, "Someone replied"))}</ul>
							</section>
						)}
					</>
				)}
			</div>
		</div>
	);
}
