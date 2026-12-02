import { cn } from "~/lib/utils";

/** One line in the chart: a label, a value per day and the Tailwind class its bars use. */
export interface ChartSeries {
	label: string;
	values: number[];
	/** A background class from the theme, e.g. `bg-primary` or `bg-primary/40`. */
	className: string;
}

interface ChartProps {
	/** What the chart is about, used in the accessible summary. */
	title: string;
	/** Local `YYYY-MM-DD` days, oldest first. */
	dates: string[];
	series: ChartSeries[];
	/** Height of the plot area; defaults to a compact bar chart. */
	heightClassName?: string;
}

/** "2026-11-03" as a short local date, without letting UTC shift the day. */
function dayLabel(key: string): string {
	const [year, month, day] = key.split("-").map(Number);
	if (!year || !month || !day) return key;
	return new Date(year, month - 1, day).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/**
 * A dependency-free bar chart: gridlines, first/mid/last date labels and up to a
 * few series, drawn with CSS heights so it reflows on phones. It is a single
 * `role="img"` with a written summary, and the legend repeats the labels in text.
 */
export function Chart({ title, dates, series, heightClassName = "h-32 sm:h-40" }: ChartProps) {
	const length = Math.max(dates.length, 1);
	const totals = series.map((s) => s.values.reduce((sum, value) => sum + value, 0));
	const max = Math.max(1, ...series.flatMap((s) => s.values));
	const allZero = totals.every((total) => total === 0);
	const perDay = dates.map((_, i) => series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
	const peak = Math.max(...perDay, 0);
	const peakIndex = perDay.indexOf(peak);
	const middle = Math.floor((length - 1) / 2);
	const last = length - 1;
	const summary =
		`${title}: ${dates.length} day${dates.length === 1 ? "" : "s"}. ` +
		series.map((s, i) => `${s.label} ${totals[i] ?? 0}`).join(", ") +
		(allZero ? ". No activity in this window." : `. Peak ${peak} on ${dayLabel(dates[peakIndex] ?? "")}.`);

	return (
		<figure className="min-w-0">
			<div role="img" aria-label={summary} className="flex min-w-0 gap-2">
				<div className="flex flex-col justify-between pb-5 text-[10px] tabular-nums text-muted-foreground" aria-hidden>
					<span>{max}</span>
					<span>0</span>
				</div>
				<div className="min-w-0 flex-1">
					<div className={cn("relative border-b border-border", heightClassName)}>
						{[0.25, 0.5, 0.75].map((at) => (
							<div key={at} className="absolute inset-x-0 border-t border-border/50" style={{ top: `${at * 100}%` }} aria-hidden />
						))}
						<div className="absolute inset-0 flex items-end gap-px">
							{dates.map((date, index) => (
								<div key={date} className="flex h-full min-w-0 flex-1 items-end justify-center gap-px">
									{series.map((s) => {
										const value = s.values[index] ?? 0;
										return (
											<div
												key={s.label}
												className={cn("w-full max-w-3 rounded-t-sm", s.className)}
												style={{ height: `${(value / max) * 100}%` }}
												title={`${dayLabel(date)}: ${s.label} ${value}`}
											/>
										);
									})}
								</div>
							))}
						</div>
						{allZero && (
							<p className="absolute inset-0 grid place-items-center text-xs text-muted-foreground">No activity in this window</p>
						)}
					</div>
					<div className="mt-1 flex justify-between text-[10px] text-muted-foreground" aria-hidden>
						<span>{dayLabel(dates[0] ?? "")}</span>
						{middle !== 0 && middle !== last && <span>{dayLabel(dates[middle] ?? "")}</span>}
						{last !== 0 && <span>{dayLabel(dates[last] ?? "")}</span>}
					</div>
				</div>
			</div>
			<figcaption className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
				{series.map((s, i) => (
					<span key={s.label} className="inline-flex items-center gap-1.5">
						<span className={cn("size-2.5 rounded-sm", s.className)} aria-hidden />
						{s.label} <span className="tabular-nums">{totals[i] ?? 0}</span>
					</span>
				))}
			</figcaption>
		</figure>
	);
}
