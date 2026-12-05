/** Assigning a conversation to a member, and the small badge that shows it. */
import { Check, ChevronDown, UserRoundCheck } from "lucide-react";
import type { Member } from "../../../shared/api";
import { Button } from "~/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { avatarColor } from "~/lib/format";
import { cn } from "~/lib/utils";

/** "sofia@example.com" → "sofia"; enough to tell teammates apart in a list. */
export function shortAddress(address: string): string {
	return address.split("@")[0] || address;
}

/** The coloured initial circle plus, optionally, the person's short address. */
export function AssigneeBadge({
	email,
	showName = false,
	className,
}: {
	email: string;
	showName?: boolean;
	className?: string;
}) {
	return (
		<span
			className={cn(
				"inline-flex max-w-full items-center gap-1 rounded-full bg-muted/70 py-0.5 pr-1.5 pl-0.5 text-[11px] font-normal text-foreground/80",
				className,
			)}
			title={`Assigned to ${email}`}
		>
			<span
				aria-hidden
				className="flex size-4 shrink-0 items-center justify-center rounded-full text-[9px] font-semibold text-white"
				style={{ backgroundColor: avatarColor(email) }}
			>
				{email.trim().charAt(0).toUpperCase() || "?"}
			</span>
			{showName ? <span className="truncate">{shortAddress(email)}</span> : <span className="sr-only">Assigned to {email}</span>}
		</span>
	);
}

/** Everyone who can take work: owners and members, never a read-only viewer. */
function assignable(members: Member[], me: string): Member[] {
	const seen = new Set<string>();
	const list: Member[] = [];
	for (const member of members) {
		if (member.role === "viewer" || seen.has(member.userEmail)) continue;
		seen.add(member.userEmail);
		list.push(member);
	}
	// An administrator can open a mailbox without a membership row.
	const myEmail = me.trim().toLowerCase();
	if (myEmail && !seen.has(myEmail)) list.unshift({ mailboxId: "", userEmail: myEmail, role: "owner", createdAt: 0 });
	return list.sort((a, b) => a.userEmail.localeCompare(b.userEmail));
}

export function AssignmentMenu({
	assignedTo,
	members,
	me,
	onAssign,
	disabled = false,
}: {
	assignedTo: string | null;
	members: Member[];
	/** The signed-in person's address, so they can always take a conversation. */
	me: string;
	onAssign: (to: string | null) => void;
	disabled?: boolean;
}) {
	if (disabled) {
		return assignedTo ? <AssigneeBadge email={assignedTo} showName className="h-8 px-2" /> : null;
	}
	const people = assignable(members, me);

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant="outline" size="sm" className="max-w-52 gap-1.5 rounded-full">
					{assignedTo ? (
						<AssigneeBadge email={assignedTo} showName />
					) : (
						<>
							<UserRoundCheck className="size-4" aria-hidden />
							<span>Assign</span>
						</>
					)}
					<ChevronDown className="size-3.5 shrink-0 opacity-60" aria-hidden />
					<span className="sr-only">{assignedTo ? `Assigned to ${assignedTo}. Change assignee` : "Assign this conversation"}</span>
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="min-w-56">
				<DropdownMenuLabel>Assign conversation</DropdownMenuLabel>
				<DropdownMenuItem onSelect={() => onAssign(null)} disabled={assignedTo === null}>
					<span className="flex-1">Nobody</span>
					{assignedTo === null && <Check className="size-4" aria-hidden />}
				</DropdownMenuItem>
				{people.length > 0 && <DropdownMenuSeparator />}
				{people.map((person) => (
					<DropdownMenuItem key={person.userEmail} onSelect={() => onAssign(person.userEmail)}>
						<span
							aria-hidden
							className="flex size-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-white"
							style={{ backgroundColor: avatarColor(person.userEmail) }}
						>
							{person.userEmail.charAt(0).toUpperCase()}
						</span>
						<span className="min-w-0 flex-1">
							<span className="block truncate">{shortAddress(person.userEmail)}</span>
							<span className="block truncate text-xs text-muted-foreground">{person.userEmail}</span>
						</span>
						{assignedTo === person.userEmail && <Check className="size-4 shrink-0" aria-hidden />}
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
