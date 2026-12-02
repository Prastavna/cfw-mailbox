import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
	BarChart3,
	CheckCheck,
	Database,
	Eye,
	HardDrive,
	Inbox,
	MessagesSquare,
	MousePointerClick,
	Paperclip,
	RefreshCw,
	Send,
	TriangleAlert,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import type { DeliveryStatus } from "../../shared/delivery";
import { DELIVERY_EVENT_INFO } from "../../shared/delivery";
import {
	ANALYTICS_DAYS,
	AUTH_METHODS,
	type AnalyticsAuthCounts,
	type AnalyticsDays,
	type AnalyticsMessage,
	type AnalyticsResponse,
	type AuthBucket,
	type AuthMethod,
	DEFAULT_ANALYTICS_DAYS,
} from "../../shared/analytics";
import { Chart } from "~/components/analytics/Chart";
import { Avatar, AvatarFallback } from "~/components/ui/avatar";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { apiFetch, queryKeys } from "~/lib/api";
import { avatarColor, formatListDate, formatSize, initial } from "~/lib/format";
import { useMailboxContext } from "~/lib/mailbox-context";
import { cn } from "~/lib/utils";

type AnalyticsTab = "overview" | "engagement" | "inbound" | "usage";
type ChartMode = "mail" | "engagement";
type Icon = typeof Send;

const RANGE_LABEL: Record<AnalyticsDays, string> = { 7: "7 days", 30: "30 days", 90: "90 days" };
const FOLDER_LABELS: [keyof AnalyticsResponse["inbound"]["folders"], string][] = [
	["inbox", "Inbox"],
	["spam", "Spam"],
	["screener", "Screener"],
	["trash", "Trash"],
	["archive", "Archive"],
];
const AUTH_BUCKETS: readonly AuthBucket[] = ["pass", "fail", "none", "other"];
const AUTH_BAR: Record<AuthBucket, string> = {
	pass: "bg-emerald-600/80 dark:bg-emerald-400/70",
	fail: "bg-destructive/80",
	none: "bg-muted-foreground/35",
	other: "bg-amber-500/80",
};

const count = (value: number) => value.toLocaleString();
const percent = (value: number | null) => (value === null ? "—" : `${(value * 100).toFixed(1)}%`);

/**
 * /mail/:mailboxId/analytics: what this mailbox sent, received and engaged with
 * over the last 7, 30 or 90 days. Every figure is computed from the mailbox's
 * own local data; Cloudflare's confirmation and DMARC reports are not included.
 */
export default function AnalyticsRoute() {
	const { mailbox } = useMailboxContext();
	const [days, setDays] = useState<AnalyticsDays>(DEFAULT_ANALYTICS_DAYS);
	const [tab, setTab] = useState<AnalyticsTab>("overview");

	useEffect(() => {
		document.title = `Analytics - ${mailbox.address} - Mail`;
	}, [mailbox.address]);

	const analytics = useQuery({
		queryKey: queryKeys.analytics(mailbox.id, days),
		queryFn: () =>
			apiFetch<AnalyticsResponse>(`/mailboxes/${mailbox.id}/analytics?days=${days}&tz=${new Date().getTimezoneOffset()}`),
		placeholderData: keepPreviousData,
		staleTime: 30_000,
	});

	const data = analytics.data;
	const empty = data !== undefined && data.overview.sent === 0 && data.overview.received === 0;

	return (
		<div className="flex h-full flex-col">
			<header className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
				<div className="mr-auto min-w-0">
					<h1 className="text-lg font-medium">Analytics</h1>
					<p className="truncate text-xs text-muted-foreground">{mailbox.address}</p>
				</div>
				<div className="flex items-center gap-0.5 rounded-lg bg-muted p-[3px]" role="group" aria-label="Time range">
					{ANALYTICS_DAYS.map((option) => (
						<Button
							key={option}
							variant="ghost"
							size="xs"
							aria-pressed={days === option}
							onClick={() => setDays(option)}
							className={cn(
								"rounded-md px-2 tabular-nums",
								days === option && "bg-background text-foreground shadow-sm hover:bg-background",
							)}
						>
							{RANGE_LABEL[option]}
						</Button>
					))}
				</div>
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label="Refresh analytics"
					onClick={() => void analytics.refetch()}
					disabled={analytics.isFetching}
				>
					<RefreshCw className={cn("size-4", analytics.isFetching && "animate-spin")} aria-hidden />
				</Button>
			</header>

			<Tabs value={tab} onValueChange={(value) => setTab(value as AnalyticsTab)} className="min-h-0 flex-1 gap-0">
				<div className="overflow-x-auto border-b px-2 sm:px-4">
					<TabsList className="h-auto w-max justify-start gap-1 bg-transparent p-0">
						{(
							[
								["overview", "Overview"],
								["engagement", "Engagement"],
								["inbound", "Inbound"],
								["usage", "Usage"],
							] as [AnalyticsTab, string][]
						).map(([value, label]) => (
							<TabsTrigger key={value} value={value} className="gap-1.5 rounded-t-md rounded-b-none px-3 py-2">
								{label}
							</TabsTrigger>
						))}
					</TabsList>
				</div>

				<div className="min-h-0 flex-1 overflow-y-auto">
					{analytics.isError ? (
						<ErrorPanel message={analytics.error.message} onRetry={() => void analytics.refetch()} />
					) : analytics.isPending || !data ? (
						<TabSkeleton tab={tab} />
					) : empty ? (
						<EmptyWindow days={days} />
					) : (
						<>
							<TabsContent value="overview" className="mt-0 space-y-4 p-4">
								<OverviewTab data={data} />
							</TabsContent>
							<TabsContent value="engagement" className="mt-0 space-y-4 p-4">
								<EngagementTab data={data} mailboxId={mailbox.id} />
							</TabsContent>
							<TabsContent value="inbound" className="mt-0 space-y-4 p-4">
								<InboundTab data={data} />
							</TabsContent>
							<TabsContent value="usage" className="mt-0 space-y-4 p-4">
								<UsageTab data={data} days={days} />
							</TabsContent>
						</>
					)}
				</div>
			</Tabs>
		</div>
	);
}

function Tile({ label, value, hint, icon: Icon }: { label: string; value: string; hint?: string; icon?: Icon }) {
	return (
		<div role="group" aria-label={`${label}: ${value}`} className="min-w-0 rounded-2xl bg-mail-surface p-4 shadow-xs">
			<div className="flex items-center gap-1.5 text-xs text-muted-foreground">
				{Icon && <Icon className="size-3.5" aria-hidden />}
				<span className="truncate">{label}</span>
			</div>
			<p className="mt-1 truncate text-2xl font-semibold tabular-nums">{value}</p>
			{hint && <p className="mt-0.5 truncate text-xs text-muted-foreground">{hint}</p>}
		</div>
	);
}

function Card({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
	return (
		<section className="min-w-0 rounded-2xl bg-mail-surface p-4 shadow-xs">
			<div className="mb-3">
				<h2 className="text-sm font-medium">{title}</h2>
				{description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
			</div>
			{children}
		</section>
	);
}

function SeriesToggle({ mode, onChange }: { mode: ChartMode; onChange: (mode: ChartMode) => void }) {
	return (
		<div className="flex items-center gap-0.5 rounded-lg bg-muted p-[3px]" role="group" aria-label="Chart series">
			{(
				[
					["mail", "Mail"],
					["engagement", "Engagement"],
				] as [ChartMode, string][]
			).map(([value, label]) => (
				<Button
					key={value}
					variant="ghost"
					size="xs"
					aria-pressed={mode === value}
					onClick={() => onChange(value)}
					className={cn("rounded-md px-2", mode === value && "bg-background text-foreground shadow-sm hover:bg-background")}
				>
					{label}
				</Button>
			))}
		</div>
	);
}

function OverviewTab({ data }: { data: AnalyticsResponse }) {
	const [mode, setMode] = useState<ChartMode>("mail");
	const { overview, window } = data;
	const mail = [
		{ label: "Sent", values: overview.timeseries.map((point) => point.sent), className: "bg-primary" },
		{ label: "Received", values: overview.timeseries.map((point) => point.received), className: "bg-primary/40" },
	];
	const engagement = [
		{ label: "Opened", values: overview.timeseries.map((point) => point.opened), className: "bg-primary" },
		{ label: "Clicked", values: overview.timeseries.map((point) => point.clicked), className: "bg-primary/40" },
	];

	return (
		<>
			<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
				<Tile label="Sent" value={count(overview.sent)} icon={Send} />
				<Tile label="Delivered" value={count(overview.delivered)} icon={CheckCheck} />
				<Tile label="Bounced" value={count(overview.bounced)} icon={TriangleAlert} />
				<Tile label="Opened" value={count(overview.opened)} icon={Eye} />
				<Tile label="Clicked" value={count(overview.clicked)} icon={MousePointerClick} />
				<Tile label="Received" value={count(overview.received)} icon={Inbox} />
			</div>

			<Card title="Daily activity">
				<div className="mb-3 flex flex-wrap items-center justify-between gap-2">
					<p className="text-xs text-muted-foreground">
						{window.days} days, counted on the day the message was sent or received.
					</p>
					<SeriesToggle mode={mode} onChange={setMode} />
				</div>
				<Chart
					title={mode === "mail" ? "Sent and received mail per day" : "Opened and clicked mail per day"}
					dates={window.dates}
					series={mode === "mail" ? mail : engagement}
				/>
			</Card>

			<Card title="Rates" description="Open and click rates use delivered mail when there is any, and sent mail otherwise.">
				<dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
					{(
						[
							["Delivery", overview.rates.delivery],
							["Bounce", overview.rates.bounce],
							["Open", overview.rates.open],
							["Click", overview.rates.click],
						] as [string, number | null][]
					).map(([label, value]) => (
						<div key={label}>
							<dt className="text-xs text-muted-foreground">{label} rate</dt>
							<dd className="mt-0.5 text-xl font-semibold tabular-nums">{percent(value)}</dd>
						</div>
					))}
				</dl>
			</Card>

			<p className="text-xs text-muted-foreground">
				These are local figures from this mailbox. Cloudflare confirmation and DMARC are not included.
			</p>
		</>
	);
}

function EngagementTab({ data, mailboxId }: { data: AnalyticsResponse; mailboxId: string }) {
	const { totals, messages, links } = data.engagement;
	return (
		<>
			<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
				<Tile label="Opened" value={count(totals.opened)} icon={Eye} />
				<Tile label="Clicked" value={count(totals.clicked)} icon={MousePointerClick} />
				<Tile label="Open rate" value={percent(totals.openRate)} />
				<Tile label="Click rate" value={percent(totals.clickRate)} />
			</div>

			<Card title="Messages" description="The newest sent messages in this window, up to 100.">
				{messages.length === 0 ? (
					<EmptyRow>No sent mail in this window.</EmptyRow>
				) : (
					<TableWrap>
						<table className="w-full min-w-[640px] text-sm">
							<thead>
								<tr className="border-b text-left text-xs text-muted-foreground">
									<th scope="col" className="w-full py-2 pr-4 font-medium">Subject</th>
									<th scope="col" className="py-2 pr-4 font-medium">Sent</th>
									<th scope="col" className="py-2 pr-4 font-medium">Status</th>
									<th scope="col" className="py-2 pr-4 text-right font-medium">Opens</th>
									<th scope="col" className="py-2 pr-4 text-right font-medium">Clicks</th>
									<th scope="col" className="py-2 text-right font-medium">Last engaged</th>
								</tr>
							</thead>
							<tbody>
								{messages.map((message) => (
									<MessageRow key={message.id} message={message} mailboxId={mailboxId} />
								))}
							</tbody>
						</table>
					</TableWrap>
				)}
			</Card>

			<Card title="Links" description="Tracked links people followed, newest activity first.">
				{links.length === 0 ? (
					<EmptyRow>No tracked link was clicked in this window.</EmptyRow>
				) : (
					<TableWrap>
						<table className="w-full min-w-[480px] text-sm">
							<thead>
								<tr className="border-b text-left text-xs text-muted-foreground">
									<th scope="col" className="w-full py-2 pr-4 font-medium">URL</th>
									<th scope="col" className="py-2 pr-4 text-right font-medium">Clicks</th>
									<th scope="col" className="py-2 text-right font-medium">Last clicked</th>
								</tr>
							</thead>
							<tbody>
								{links.map((link) => (
									<tr key={link.url} className="border-b last:border-0">
										<td className="w-full max-w-0 py-2 pr-4">
											<a
												href={link.url}
												target="_blank"
												rel="noopener noreferrer"
												title={link.url}
												className="block truncate font-mono text-xs hover:underline"
											>
												{link.url}
											</a>
										</td>
										<td className="py-2 pr-4 text-right tabular-nums">{count(link.clicks)}</td>
										<td className="py-2 text-right whitespace-nowrap text-muted-foreground">
											{formatListDate(link.lastClickedAt)}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</TableWrap>
				)}
			</Card>
		</>
	);
}

function MessageRow({ message, mailboxId }: { message: AnalyticsMessage; mailboxId: string }) {
	const lastEngaged = Math.max(message.lastOpenedAt ?? 0, message.lastClickedAt ?? 0);
	return (
		<tr className="border-b last:border-0">
			<td className="w-full max-w-0 py-2 pr-4">
				<Link to={`/mail/${mailboxId}/sent/${message.threadId}`} className="block truncate hover:underline">
					{message.subject || "(no subject)"}
				</Link>
				<span className="block text-xs text-muted-foreground">
					{message.recipientCount === 1 ? "1 recipient" : `${count(message.recipientCount)} recipients`}
				</span>
			</td>
			<td className="py-2 pr-4 whitespace-nowrap text-muted-foreground">{formatListDate(message.sentAt)}</td>
			<td className="py-2 pr-4">
				<StatusChip status={message.status} />
			</td>
			<td className="py-2 pr-4 text-right tabular-nums">{count(message.opens)}</td>
			<td className="py-2 pr-4 text-right tabular-nums">{count(message.clicks)}</td>
			<td className="py-2 text-right whitespace-nowrap text-muted-foreground">{lastEngaged ? formatListDate(lastEngaged) : "—"}</td>
		</tr>
	);
}

function StatusChip({ status }: { status: DeliveryStatus | null }) {
	if (status === null) return <Badge variant="outline">Pending</Badge>;
	const bad = status === "bounced" || status === "soft_bounced" || status === "rejected" || status === "failed" || status === "complained";
	return <Badge variant={bad ? "destructive" : "outline"}>{DELIVERY_EVENT_INFO[status].label}</Badge>;
}

function InboundTab({ data }: { data: AnalyticsResponse }) {
	const { inbound, window } = data;
	const received = inbound.received;
	const maxAuth = Math.max(
		1,
		...AUTH_METHODS.flatMap((method) => AUTH_BUCKETS.map((bucket) => inbound.auth[method][bucket])),
	);

	return (
		<>
			{received === 0 ? (
				<div className="rounded-2xl bg-mail-surface p-6 text-center text-sm text-muted-foreground shadow-xs">
					No received mail in this window.
				</div>
			) : (
				<>
					<Card
						title="Received per day"
						description={`${count(received)} received in ${window.days} days, ${count(inbound.unread)} still unread.`}
					>
						<Chart
							title="Received mail per day"
							dates={window.dates}
							series={[{ label: "Received", values: data.overview.timeseries.map((point) => point.received), className: "bg-primary" }]}
						/>
					</Card>

					<div className="grid gap-4 lg:grid-cols-2">
						<Card title="Folders" description="A message counts in the first folder that matches, in this order.">
							<ul className="space-y-2.5">
								{FOLDER_LABELS.map(([key, label]) => {
									const value = inbound.folders[key];
									return (
										<li key={key}>
											<div className="flex items-baseline justify-between gap-2 text-sm">
												<span>{label}</span>
												<span className="tabular-nums">{count(value)}</span>
											</div>
											<div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
												<div
													className="h-full rounded-full bg-primary"
													style={{ width: `${received ? (value / received) * 100 : 0}%` }}
												/>
											</div>
										</li>
									);
								})}
							</ul>
						</Card>

						<Card title="Authentication" description="SPF, DKIM and DMARC verdicts recorded when the mail arrived.">
							<div className="grid gap-4 sm:grid-cols-3">
								{AUTH_METHODS.map((method) => (
									<AuthHistogram key={method} method={method} counts={inbound.auth[method]} max={maxAuth} />
								))}
							</div>
						</Card>
					</div>

					<div className="grid gap-4 lg:grid-cols-2">
						<Card title="Top senders">
							{inbound.topSenders.length === 0 ? (
								<EmptyRow>No senders in this window.</EmptyRow>
							) : (
								<TableWrap>
									<table className="w-full min-w-[360px] text-sm">
										<thead>
											<tr className="border-b text-left text-xs text-muted-foreground">
												<th scope="col" className="w-full py-2 pr-4 font-medium">Sender</th>
												<th scope="col" className="py-2 pr-4 text-right font-medium">Messages</th>
												<th scope="col" className="py-2 text-right font-medium">Last</th>
											</tr>
										</thead>
										<tbody>
											{inbound.topSenders.map((sender) => (
												<tr key={sender.address} className="border-b last:border-0">
													<td className="w-full max-w-0 py-2 pr-4">
														<div className="flex items-center gap-2">
															<Avatar className="size-7 shrink-0">
																<AvatarFallback
																	className="text-xs font-medium text-white"
																	style={{ backgroundColor: avatarColor(sender.address) }}
																>
																	{initial(sender)}
																</AvatarFallback>
															</Avatar>
															<span className="min-w-0">
																<span className="block truncate font-medium">{sender.name || sender.address}</span>
																{sender.name && (
																	<span className="block truncate text-xs text-muted-foreground">{sender.address}</span>
																)}
															</span>
														</div>
													</td>
													<td className="py-2 pr-4 text-right tabular-nums">{count(sender.count)}</td>
													<td className="py-2 text-right whitespace-nowrap text-muted-foreground">
														{formatListDate(sender.lastAt)}
													</td>
												</tr>
											))}
										</tbody>
									</table>
								</TableWrap>
							)}
						</Card>

						<Card title="Top recipients" description="The addresses mail actually arrived at, so aliases and catch-all traffic show up here.">
							{inbound.topRecipients.length === 0 ? (
								<EmptyRow>No recipients in this window.</EmptyRow>
							) : (
								<TableWrap>
									<table className="w-full min-w-[360px] text-sm">
										<thead>
											<tr className="border-b text-left text-xs text-muted-foreground">
												<th scope="col" className="w-full py-2 pr-4 font-medium">Address</th>
												<th scope="col" className="py-2 text-right font-medium">Messages</th>
											</tr>
										</thead>
										<tbody>
											{inbound.topRecipients.map((recipient) => (
												<tr key={recipient.address} className="border-b last:border-0">
													<td className="w-full max-w-0 py-2 pr-4">
														<span className="block truncate">{recipient.address}</span>
													</td>
													<td className="py-2 text-right tabular-nums">{count(recipient.count)}</td>
												</tr>
											))}
										</tbody>
									</table>
								</TableWrap>
							)}
						</Card>
					</div>
				</>
			)}
		</>
	);
}

function AuthHistogram({ method, counts, max }: { method: AuthMethod; counts: AnalyticsAuthCounts; max: number }) {
	const label = method.toUpperCase();
	return (
		<div>
			<h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</h3>
			<div
				className="mt-2 flex h-20 items-end gap-1 border-b border-border"
				role="img"
				aria-label={`${label}: ${AUTH_BUCKETS.map((bucket) => `${counts[bucket]} ${bucket}`).join(", ")}`}
			>
				{AUTH_BUCKETS.map((bucket) => {
					const value = counts[bucket];
					return (
						<div
							key={bucket}
							className={cn("min-w-0 flex-1 rounded-t-sm", AUTH_BAR[bucket])}
							style={{ height: `${(value / max) * 100}%` }}
							title={`${label} ${bucket}: ${value}`}
						/>
					);
				})}
			</div>
			<div className="mt-1 flex gap-1 text-center text-[10px] text-muted-foreground">
				{AUTH_BUCKETS.map((bucket) => (
					<span key={bucket} className="min-w-0 flex-1">
						<span className="block tabular-nums text-foreground">{count(counts[bucket])}</span>
						{bucket}
					</span>
				))}
			</div>
		</div>
	);
}

function UsageTab({ data, days }: { data: AnalyticsResponse; days: AnalyticsDays }) {
	const { usage } = data;
	const ratio = usage.databaseLimitBytes > 0 ? usage.databaseBytes / usage.databaseLimitBytes : 0;
	const used = Math.min(100, Math.max(0, ratio * 100));
	const warn = ratio >= 0.8;

	return (
		<>
			<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
				<Tile label="Messages" value={count(usage.messages)} icon={MessagesSquare} />
				<Tile label="Message bytes" value={formatSize(usage.messageBytes)} icon={HardDrive} />
				<Tile
					label="Attachments"
					value={count(usage.attachments.count)}
					hint={formatSize(usage.attachments.bytes)}
					icon={Paperclip}
				/>
				<Tile label="Sent" value={count(usage.sent)} hint={`in the last ${RANGE_LABEL[days]}`} icon={Send} />
				<Tile label="Received" value={count(usage.received)} hint={`in the last ${RANGE_LABEL[days]}`} icon={Inbox} />
			</div>

			<Card title="Database" description="The mailbox's own SQLite storage, which is what the size limit applies to.">
				<div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
					<span className="inline-flex items-center gap-1.5 text-muted-foreground">
						<Database className="size-4" aria-hidden /> {formatSize(usage.databaseBytes)} of {formatSize(usage.databaseLimitBytes)}
					</span>
					<span className={cn("tabular-nums", warn && "text-amber-600 dark:text-amber-400")}>{used.toFixed(1)}%</span>
				</div>
				<div
					role="progressbar"
					aria-label="Database size used"
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={Math.round(used)}
					aria-valuetext={`${used.toFixed(1)}% of the database limit used`}
					className="mt-2 h-2 overflow-hidden rounded-full bg-muted"
				>
					<div
						className={cn("h-full rounded-full", warn ? "bg-amber-500" : "bg-primary")}
						style={{ width: `${used}%` }}
					/>
				</div>
				<p className={cn("mt-2 text-xs", warn ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")}>
					{warn
						? "The mailbox is past 80% of its storage limit. Delete old mail or empty Trash and Spam to free space."
						: "The limit is per mailbox. Attachments count toward it once they are stored here."}
				</p>
			</Card>
		</>
	);
}

function TableWrap({ children }: { children: React.ReactNode }) {
	return <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">{children}</div>;
}

function EmptyRow({ children }: { children: React.ReactNode }) {
	return <p className="py-6 text-center text-sm text-muted-foreground">{children}</p>;
}

function EmptyWindow({ days }: { days: AnalyticsDays }) {
	return (
		<div className="grid place-items-center px-6 py-16 text-center">
			<BarChart3 className="size-8 text-muted-foreground" aria-hidden />
			<p className="mt-3 text-sm font-medium">No activity in the last {days} days</p>
			<p className="mt-1 max-w-sm text-xs text-muted-foreground">
				Send or receive some mail, or choose a wider range, to see figures here.
			</p>
		</div>
	);
}

function ErrorPanel({ message, onRetry }: { message: string; onRetry: () => void }) {
	return (
		<div className="p-4">
			<div className="rounded-2xl bg-mail-surface p-6 text-center shadow-xs">
				<p className="text-sm font-medium">Couldn't load analytics</p>
				<p className="mt-1 text-xs text-muted-foreground">{message}</p>
				<Button variant="outline" className="mt-3" onClick={onRetry}>
					<RefreshCw aria-hidden /> Retry
				</Button>
			</div>
		</div>
	);
}

function TabSkeleton({ tab }: { tab: AnalyticsTab }) {
	const tiles = tab === "usage" ? 5 : tab === "overview" ? 6 : tab === "engagement" ? 4 : 2;
	return (
		<div className="space-y-4 p-4" aria-busy aria-label="Loading analytics">
			<div
				className={cn(
					"grid grid-cols-2 gap-3",
					tab === "overview" || tab === "usage" ? "sm:grid-cols-3 lg:grid-cols-6" : "sm:grid-cols-4",
				)}
			>
				{Array.from({ length: tiles }, (_, i) => (
					<Skeleton key={i} className="h-24 rounded-2xl" />
				))}
			</div>
			<Skeleton className={cn("rounded-2xl", tab === "overview" || tab === "inbound" ? "h-64" : "h-48")} />
			{tab !== "overview" && <Skeleton className="h-48 rounded-2xl" />}
		</div>
	);
}
