import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label as FieldLabel } from "~/components/ui/label";

const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** "Pick date & time" for Schedule send. */
export function SchedulePicker({ open, onOpenChange, onSchedule }: { open: boolean; onOpenChange: (open: boolean) => void; onSchedule: (at: number) => void }) {
	const [date, setDate] = useState(() => localDate(new Date(Date.now() + 86_400_000)));
	const [time, setTime] = useState("08:00");
	const at = new Date(`${date}T${time}`);
	const valid = !Number.isNaN(at.getTime()) && at.getTime() > Date.now();

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-sm">
				<form
					className="grid gap-4"
					onSubmit={(e) => {
						e.preventDefault();
						if (!valid) return;
						onOpenChange(false);
						onSchedule(at.getTime());
					}}
				>
					<DialogHeader>
						<DialogTitle>Schedule send</DialogTitle>
						<DialogDescription>The message goes out at this time.</DialogDescription>
					</DialogHeader>
					<div className="grid grid-cols-2 gap-3">
						<div className="grid gap-1.5">
							<FieldLabel htmlFor="schedule-date">Date</FieldLabel>
							<Input id="schedule-date" type="date" min={localDate(new Date())} value={date} onChange={(e) => setDate(e.target.value)} />
						</div>
						<div className="grid gap-1.5">
							<FieldLabel htmlFor="schedule-time">Time</FieldLabel>
							<Input id="schedule-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
						</div>
					</div>
					{!valid && <p className="text-sm text-destructive">Pick a time in the future.</p>}
					<DialogFooter>
						<Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
							Cancel
						</Button>
						<Button type="submit" disabled={!valid}>
							Schedule
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
