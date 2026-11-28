/** Gmail's "Schedule send" presets, in the user's local time. */

export interface SchedulePreset {
	label: string;
	at: Date;
}

const at = (base: Date, days: number, hour: number) => {
	const d = new Date(base);
	d.setDate(d.getDate() + days);
	d.setHours(hour, 0, 0, 0);
	return d;
};

export function schedulePresets(now = new Date()): SchedulePreset[] {
	const day = now.getDay(); // 0 Sunday … 6 Saturday
	const presets: SchedulePreset[] = [
		{ label: "Tomorrow morning", at: at(now, 1, 8) },
		{ label: "Tomorrow afternoon", at: at(now, 1, 13) },
	];
	// "Monday morning" is the coming Monday; on Sunday it equals "Tomorrow morning".
	if (day !== 0 && day !== 1) presets.push({ label: "Monday morning", at: at(now, 8 - day, 8) });
	return presets;
}
