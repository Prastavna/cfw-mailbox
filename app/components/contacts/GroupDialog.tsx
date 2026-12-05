import { Plus, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ADDRESS_BOOK_LIMITS, type ContactGroup, type ContactGroupInput, type ContactGroupMember, type SavedContact } from "../../../shared/api";
import { isValidAddress } from "../../../shared/address";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label as FieldLabel } from "~/components/ui/label";
import { useAddressBookActions } from "~/lib/address-book";
import { parseAddressList } from "~/lib/compose";

export interface GroupDialogProps {
	mailboxId: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** Edit this group; otherwise create one. */
	group?: ContactGroup | null;
	/** The address book, for picking members by name. */
	contacts: SavedContact[];
}

/** Create or edit a mailing list: a name and the addresses the composer should use. */
export function GroupDialog({ mailboxId, open, onOpenChange, group, contacts }: GroupDialogProps) {
	const { saveGroup } = useAddressBookActions(mailboxId);
	const [name, setName] = useState("");
	const [members, setMembers] = useState<ContactGroupMember[]>([]);
	const [query, setQuery] = useState("");
	const [address, setAddress] = useState("");
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!open) return;
		setName(group?.name ?? "");
		setMembers(group?.members ? [...group.members] : []);
		setQuery("");
		setAddress("");
		setError(null);
		// Only when the dialog opens: new mail arriving mustn't reset what's typed.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open]);

	const chosen = useMemo(() => new Set(members.map((m) => m.address)), [members]);
	const candidates = useMemo(() => {
		const q = query.trim().toLowerCase();
		const rows: { contact: SavedContact; email: string }[] = [];
		for (const contact of contacts) {
			if (q && !contact.name.toLowerCase().includes(q) && !contact.emails.some((e) => e.includes(q))) continue;
			for (const email of contact.emails) if (!chosen.has(email)) rows.push({ contact, email });
		}
		return rows.slice(0, 8);
	}, [contacts, query, chosen]);

	const add = (next: ContactGroupMember[]) => {
		const known = new Set(members.map((m) => m.address));
		const room = Math.max(0, ADDRESS_BOOK_LIMITS.membersPerGroup - members.length);
		const fresh: ContactGroupMember[] = [];
		for (const member of next) {
			if (!member.address || known.has(member.address)) continue;
			if (fresh.length >= room) break;
			known.add(member.address);
			fresh.push(member);
		}
		if (fresh.length < next.length) setError(`A group can have at most ${ADDRESS_BOOK_LIMITS.membersPerGroup} members.`);
		setMembers([...members, ...fresh]);
	};

	const addContact = (contact: SavedContact, email: string) => add([{ name: contact.name, address: email }]);

	const addTyped = () => {
		setError(null);
		const parsed = parseAddressList(address)
			.filter((a) => isValidAddress(a.address))
			.map((a) => ({ name: a.name, address: a.address.toLowerCase() }));
		if (!parsed.length) {
			setError("Type an email address, or pick someone from your contacts.");
			return;
		}
		add(parsed);
		setAddress("");
	};

	const submit = async (e: React.FormEvent) => {
		e.preventDefault();
		setError(null);
		if (!members.length) {
			setError("Add at least one member.");
			return;
		}
		const input: ContactGroupInput = { name, members };
		try {
			const saved = await saveGroup.mutateAsync({ id: group?.id, input });
			toast(group ? "Group saved." : `${saved.name} added to your groups.`);
			onOpenChange(false);
		} catch (err) {
			setError((err as Error).message);
		}
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
				<form onSubmit={submit} className="flex flex-col gap-4">
					<DialogHeader>
						<DialogTitle>{group ? "Edit group" : "New group"}</DialogTitle>
						<DialogDescription>Give the list a name, then add the people it should reach.</DialogDescription>
					</DialogHeader>

					<div className="grid gap-1.5">
						<FieldLabel htmlFor="group-name">Group name</FieldLabel>
						<Input
							id="group-name"
							value={name}
							maxLength={ADDRESS_BOOK_LIMITS.groupName}
							onChange={(e) => setName(e.target.value)}
							placeholder="Team, Customers, Newsletter…"
							autoFocus
						/>
					</div>

					<fieldset className="grid gap-2">
						<legend className="text-sm font-medium">Members</legend>
						{members.length ? (
							<ul aria-label="Group members" className="flex flex-wrap gap-1.5">
								{members.map((member) => (
									<li key={member.address} className="inline-flex max-w-full items-center gap-1 rounded-full bg-muted/60 py-0.5 pr-1 pl-2.5 text-sm">
										<span className="truncate">{member.name || member.address}</span>
										<button
											type="button"
											className="rounded-full p-0.5 hover:bg-foreground/10"
											aria-label={`Remove ${member.name || member.address}`}
											onClick={() => setMembers((current) => current.filter((m) => m.address !== member.address))}
										>
											<X className="size-3" />
										</button>
									</li>
								))}
							</ul>
						) : (
							<p className="text-sm text-muted-foreground">Nobody yet.</p>
						)}
						<div className="flex gap-1">
							<Input
								value={address}
								onChange={(e) => setAddress(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter") {
										e.preventDefault();
										addTyped();
									}
								}}
								aria-label="Add an address"
								placeholder="Add an address"
							/>
							<Button type="button" variant="outline" onClick={addTyped}>
								<Plus aria-hidden /> Add
							</Button>
						</div>
					</fieldset>

					<fieldset className="grid gap-2">
						<legend className="text-sm font-medium">From your contacts</legend>
						<Input value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Find contacts" placeholder="Find contacts" />
						{candidates.length ? (
							<ul aria-label="Contacts to add" className="max-h-40 overflow-y-auto rounded-md border">
								{candidates.map(({ contact, email }) => (
									<li key={email} className="flex items-center gap-2 border-b px-2 py-1 text-sm last:border-b-0">
										<span className="min-w-0 flex-1 truncate">
											{contact.name || email}
											{contact.name && <span className="ml-2 text-xs text-muted-foreground">{email}</span>}
										</span>
										<Button
											type="button"
											variant="ghost"
											size="xs"
											onClick={() => addContact(contact, email)}
											aria-label={`Add ${contact.name || email} to group`}
										>
											Add
										</Button>
									</li>
								))}
							</ul>
						) : (
							<p className="text-sm text-muted-foreground">{query ? "Nobody matches." : "No saved contacts to add."}</p>
						)}
					</fieldset>

					{error && (
						<p role="alert" className="text-sm text-destructive">
							{error}
						</p>
					)}
					<DialogFooter>
						<Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
							Cancel
						</Button>
						<Button type="submit" disabled={saveGroup.isPending}>
							{group ? "Save group" : "Create group"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
