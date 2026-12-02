/** Advanced → Update: which release this is, and whether GitHub has a newer one. */
import { ArrowUpCircle, RefreshCw, ShieldAlert } from "lucide-react";
import { APP_VERSION } from "../../../shared/version";
import { Button } from "~/components/ui/button";
import { useUpdateStatus } from "~/lib/api";
import { formatRelativeShort } from "~/lib/format";
import { cn } from "~/lib/utils";

/**
 * A deployment-level panel, so it has no mailbox of its own. Opening this page
 * is also what clears the dot beside Advanced (see the route).
 */
export function UpdatePanel() {
	const update = useUpdateStatus();
	const info = update.data;
	const behind = !!info?.available && !!info.latest;
	const disabled = info?.error === "Update check is off";

	const headline = behind
		? info.advisory
			? `Security update ${info.latest} is available`
			: `Version ${info.latest} is available`
		: info?.ok
			? `You're on the latest release (${info.latest})`
			: `You're on ${APP_VERSION}`;

	const details = behind
		? `You're on ${info.current}${info.publishedAt ? ` · released ${formatRelativeShort(info.publishedAt)}` : ""}`
		: disabled
			? "Update checks are turned off for this deployment (UPDATE_CHECK=off)."
			: info?.ok
				? `Checked ${formatRelativeShort(info.checkedAt)}`
				: (info?.error ?? "Couldn't check for updates");

	return (
		<section className="grid gap-4">
			<div>
				<h2 className="text-base font-medium">Update</h2>
				<p className="mt-1 max-w-prose text-sm text-muted-foreground">
					This build is {APP_VERSION}. When a newer release exists, a dot appears beside Advanced in the sidebar and goes
					away once you open this page. The check asks GitHub for the latest release; nothing about this deployment is
					sent except the version.
				</p>
			</div>

			{update.isPending ? (
				<p className="text-sm text-muted-foreground">Checking…</p>
			) : update.isError ? (
				<div className="rounded-2xl bg-mail-surface p-6 shadow-xs">
					<p className="text-sm">You're on {APP_VERSION}.</p>
					<p className="mt-1 text-sm text-muted-foreground">Couldn't check for updates: {update.error.message}</p>
					<Button variant="outline" className="mt-4" onClick={() => void update.refetch()}>
						<RefreshCw aria-hidden /> Try again
					</Button>
				</div>
			) : !info ? null : (
				<div
					className={cn(
						"rounded-2xl bg-mail-surface p-6 shadow-xs",
						info.advisory && "ring-1 ring-destructive/30",
					)}
				>
					<p className="flex items-center gap-2 text-sm font-medium">
						{info.advisory ? (
							<ShieldAlert className="size-5 shrink-0 text-destructive" aria-hidden />
						) : behind ? (
							<ArrowUpCircle className="size-5 shrink-0 text-primary" aria-hidden />
						) : null}
						{headline}
					</p>
					{behind && info.notes && <p className="mt-2 max-w-prose text-sm text-muted-foreground">{info.notes}</p>}
					<p className="mt-2 text-xs text-muted-foreground">
						{details}
						{info.deployedAt ? ` · deployed ${formatRelativeShort(Date.parse(info.deployedAt))}` : ""}
					</p>
					<div className="mt-4 flex flex-wrap gap-2">
						{behind && info.releaseUrl && (
							<Button asChild>
								<a href={info.releaseUrl} target="_blank" rel="noreferrer">
									Release notes
								</a>
							</Button>
						)}
						{!disabled && (
							<Button variant="outline" onClick={() => void update.refetch()} disabled={update.isFetching}>
								<RefreshCw className={cn(update.isFetching && "animate-spin")} aria-hidden />
								{behind ? "Check again" : "Check for updates"}
							</Button>
						)}
					</div>
				</div>
			)}
		</section>
	);
}
