import { BarChart3, BookUser, ChevronDown, ClipboardCheck, EllipsisVertical, Inbox, Pencil, Plus, Settings, SlidersHorizontal } from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router";
import { toast } from "sonner";
import type { Label } from "../../../shared/api";
import { Button } from "~/components/ui/button";
import { sidebarPages, sidebarPanels } from "~/components/extensions/registry";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import type { MailActions } from "~/lib/actions";
import { useMailboxMembers, useMe, usePendingApprovalCount, useUpdateStatus } from "~/lib/api";
import { useSettings } from "~/lib/compose-store";
import { useReadyExtensions } from "~/lib/extensions";
import { type Folder, SYSTEM_FOLDERS, UserLabelIcon } from "~/lib/folders";
import { cn } from "~/lib/utils";
import { ConfirmDialog, LabelDialog } from "./LabelDialog";

interface SidebarProps {
	mailboxId: string;
	labels: Label[] | undefined;
	collapsed: boolean;
	actions: MailActions;
	onNavigate?: () => void;
	onCompose?: () => void;
	/** A read-only delegate: no Compose button and no label editing. */
	readOnly?: boolean;
	/** More than one mailbox: offer the cross-mailbox inbox. */
	allInboxes?: boolean;
}

const LABELS_COLLAPSED_KEY = "cfw-mailbox:labels-collapsed";
const MORE_FOLDERS_KEY = "cfw-mailbox:more-folders-open";

/** These stay on show; every other system folder waits under "More". */
const PRIMARY_FOLDERS = new Set(["inbox", "starred", "snoozed", "assigned", "sent", "drafts"]);

function countFor(label: Label | undefined, mode: "unread" | "total" | "none"): number {
	if (!label || mode === "none") return 0;
	return mode === "unread" ? label.unread : label.total;
}

/** A small dot that says "there's something to read here", without a number. */
function UpdateDot({ kind, className }: { kind: "info" | "advisory"; className?: string }) {
	const label = kind === "advisory" ? "Security update available" : "Update available";
	return (
		<>
			<span
				className={cn("size-2 shrink-0 rounded-full", kind === "advisory" ? "bg-destructive" : "bg-primary", className)}
				title={label}
				aria-hidden
			/>
			<span className="sr-only">{label}</span>
		</>
	);
}

export function Sidebar({ mailboxId, labels, collapsed, actions, onNavigate, onCompose, readOnly = false, allInboxes = false }: SidebarProps) {
	const userLabels = labels?.filter((l) => l.type === "user") ?? [];
	const [dialog, setDialog] = useState<{ mode: "create" } | { mode: "edit"; label: Label } | null>(null);
	const [removing, setRemoving] = useState<Label | null>(null);
	const [labelsOpen, setLabelsOpen] = useState(true);
	const [moreOpen, setMoreOpen] = useState(false);
	const navigate = useNavigate();
	// The sidebar sits in the mailbox frame, above the folder route, so useParams() has no folder here.
	const { pathname } = useLocation();
	const prefix = `/mail/${mailboxId}/`;
	const folder = pathname.startsWith(prefix) ? pathname.slice(prefix.length).split("/")[0] : undefined;
	const ready = useReadyExtensions();
	const pages = sidebarPages(ready);
	const panels = sidebarPanels(ready);
	const pendingApprovals = usePendingApprovalCount(mailboxId).data?.count ?? 0;
	// The dot on Advanced clears once that person has opened the page for this release.
	const update = useUpdateStatus().data;
	const updateDot = update?.available && update.latest !== update.seen ? (update.advisory ? "advisory" : "info") : undefined;
	// The Screener appears once it's switched on, or while it still holds mail after being switched off.
	const { data: settings } = useSettings(mailboxId);
	const showScreener = !!settings?.screener || (labels?.find((l) => l.id === "SCREENER")?.total ?? 0) > 0;
	// "Assigned to me" is for mailboxes more than one person works in. An admin
	// can open a mailbox without a membership row, so count the signed-in person too.
	const { data: members } = useMailboxMembers(mailboxId);
	const { data: me } = useMe();
	const showAssigned = new Set([...(members ?? []).map((m) => m.userEmail), me?.email ?? ""]).size > 1;

	// Read after mount: the app renders on the server first, where storage doesn't exist.
	useEffect(() => {
		try {
			if (localStorage.getItem(LABELS_COLLAPSED_KEY) === "1") setLabelsOpen(false);
			if (localStorage.getItem(MORE_FOLDERS_KEY) === "1") setMoreOpen(true);
		} catch {
			// Storage unavailable; start expanded.
		}
	}, []);

	// Opening a conversation that lives under "More" reveals it.
	useEffect(() => {
		if (SYSTEM_FOLDERS.some((f) => !PRIMARY_FOLDERS.has(f.slug) && f.slug === folder)) setMoreOpen(true);
	}, [folder]);

	const toggleMore = () => {
		setMoreOpen((wasOpen) => {
			try {
				localStorage.setItem(MORE_FOLDERS_KEY, wasOpen ? "0" : "1");
			} catch {
				// Not important.
			}
			return !wasOpen;
		});
	};

	const toggleLabels = () => {
		setLabelsOpen((wasOpen) => {
			try {
				localStorage.setItem(LABELS_COLLAPSED_KEY, wasOpen ? "1" : "0");
			} catch {
				// Not important.
			}
			return !wasOpen;
		});
	};

	const item = (to: string, name: string, Icon: typeof UserLabelIcon, count: number, opts: { color?: string | null; menu?: React.ReactNode; dot?: "info" | "advisory"; indent?: number; ariaLabel?: string } = {}) => {
		const link = (
			<NavLink
				to={to}
				onClick={onNavigate}
				aria-label={opts.ariaLabel}
				style={!collapsed && opts.indent ? { paddingLeft: `${1.5 + opts.indent}rem` } : undefined}
				className={({ isActive }) =>
					cn(
						"relative flex h-8 items-center gap-4 rounded-r-full pr-3 text-sm text-foreground/90 transition-colors",
						collapsed ? "w-12 justify-center rounded-full px-0" : "pl-6",
						opts.menu && !collapsed && "pr-9",
						isActive ? "bg-mail-active font-semibold text-mail-active-foreground" : "hover:bg-mail-hover",
						count > 0 && "font-semibold",
					)
				}
			>
				<Icon className="size-[18px] shrink-0" style={opts.color ? { color: opts.color, fill: opts.color } : undefined} aria-hidden />
				{!collapsed && (
					<>
						<span className="flex-1 truncate">{name}</span>
						{opts.dot && <UpdateDot kind={opts.dot} />}
						{count > 0 && <span className="text-xs tabular-nums">{count.toLocaleString()}</span>}
					</>
				)}
				{collapsed && opts.dot && <UpdateDot kind={opts.dot} className="absolute top-1.5 right-1.5" />}
				{collapsed && <span className="sr-only">{name}</span>}
			</NavLink>
		);
		if (!collapsed) {
			return (
				<div key={to} className="group relative">
					{link}
					{opts.menu}
				</div>
			);
		}
		return (
			<Tooltip key={to}>
				{/* Wrapped: TooltipTrigger's Slot can't merge NavLink's function className. */}
				<TooltipTrigger asChild>
					<span className="block">{link}</span>
				</TooltipTrigger>
				<TooltipContent side="right">
					{name}
					{count > 0 ? ` (${count})` : ""}
				</TooltipContent>
			</Tooltip>
		);
	};

	const sublabels = removing ? userLabels.filter((l) => l.name.toLowerCase().startsWith(`${removing.name.toLowerCase()}/`)).length : 0;

	const labelMenu = (label: Label) => (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="icon-sm"
					className="absolute top-0.5 right-1 rounded-full opacity-0 group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
					aria-label={`Options for ${label.name}`}
				>
					<EllipsisVertical className="size-4" />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" side="right">
				<DropdownMenuItem onSelect={() => setDialog({ mode: "edit", label })}>Edit</DropdownMenuItem>
				<DropdownMenuItem onSelect={() => setRemoving(label)} variant="destructive">
					Remove label
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);

	const folders = SYSTEM_FOLDERS.filter(
		(f) => (f.slug !== "screener" || showScreener) && (f.slug !== "assigned" || showAssigned),
	);
	const folderRow = (f: Folder) =>
		item(`/mail/${mailboxId}/${f.slug}`, f.name, f.icon, countFor(labels?.find((l) => l.id === f.labelId), f.count));
	const primaryFolders = folders.filter((f) => PRIMARY_FOLDERS.has(f.slug));
	const moreFolders = folders.filter((f) => !PRIMARY_FOLDERS.has(f.slug));
	// A collapsed "More" stands in for the folder being viewed.
	const hiddenFolderActive = !moreOpen && moreFolders.some((f) => f.slug === folder);

	return (
		<nav aria-label="Folders" className={cn("flex min-h-full flex-col gap-1 py-2", collapsed ? "items-center px-2" : "pr-3")}>
			<div className={cn("mb-3", collapsed ? "" : "pl-2")}>
				{onCompose && (
					<Button
						onClick={onCompose}
						aria-label="Compose"
						className={cn(
							"h-14 rounded-2xl bg-mail-compose text-mail-active-foreground shadow-none hover:bg-mail-compose/80 hover:shadow-md",
							collapsed ? "w-14 px-0" : "gap-3 px-5 text-sm",
						)}
					>
						<Pencil className="size-5" aria-hidden />
						{!collapsed && "Compose"}
					</Button>
				)}
			</div>

			{allInboxes && item("/unified", "All inboxes", Inbox, 0)}

			{primaryFolders.flatMap((f) => {
				const row = folderRow(f);
				// Agent sends waiting for a person, right below Drafts.
				if (f.slug !== "drafts") return [row];
				return [row, item(`/mail/${mailboxId}/approvals`, "Approvals", ClipboardCheck, pendingApprovals)];
			})}

			{/* Secondary folders fold away so the sidebar stays short. */}
			{!collapsed && (
				<button
					type="button"
					onClick={toggleMore}
					aria-expanded={moreOpen}
					aria-label="More folders"
					className={cn(
						"flex h-8 items-center gap-4 rounded-r-full pr-3 pl-6 text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
						hiddenFolderActive ? "bg-mail-active font-semibold text-mail-active-foreground" : "text-foreground/90 hover:bg-mail-hover",
					)}
				>
					<ChevronDown className={cn("size-[18px] shrink-0 transition-transform", !moreOpen && "-rotate-90")} aria-hidden />
					<span className="flex-1 text-left">More</span>
				</button>
			)}
			{(collapsed || moreOpen) && moreFolders.map(folderRow)}

			{!collapsed && (
				<div className="mt-4 mb-1 flex items-center justify-between pr-1 pl-5">
					<button
						type="button"
						onClick={toggleLabels}
						aria-expanded={labelsOpen}
						className="flex items-center gap-1 rounded px-1 py-0.5 text-sm font-medium hover:bg-mail-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
					>
						Labels
						<ChevronDown className={cn("size-4 text-muted-foreground transition-transform", !labelsOpen && "-rotate-90")} aria-hidden />
					</button>
					{!readOnly && (
						<Tooltip>
							<TooltipTrigger asChild>
								<Button variant="ghost" size="icon-sm" className="rounded-full" onClick={() => setDialog({ mode: "create" })} aria-label="Create new label">
									<Plus className="size-4" />
								</Button>
							</TooltipTrigger>
							<TooltipContent>Create new label</TooltipContent>
						</Tooltip>
					)}
				</div>
			)}
			{labelsOpen &&
				userLabels.map((l) => {
					const segments = l.name.split("/");
					const depth = segments.length - 1;
					return item(`/mail/${mailboxId}/${l.id}`, segments.at(-1) ?? l.name, UserLabelIcon, l.rollupUnread ?? l.unread, {
						color: l.color,
						menu: readOnly ? undefined : labelMenu(l),
						indent: depth,
						ariaLabel: l.name,
					});
				})}

			<div className={cn("mt-4 border-t pt-3", collapsed && "w-12")}>
				{item(`/mail/${mailboxId}/analytics`, "Analytics", BarChart3, 0)}
				{item(`/mail/${mailboxId}/contacts`, "Contacts", BookUser, 0)}
				{pages.map((p) => item(`/mail/${mailboxId}/ext/${p.id}`, p.label, p.icon, 0))}
			</div>

			<div className="sticky bottom-0 mt-auto border-t bg-mail-canvas pt-3">
				{panels.map((panel) => (
					<Suspense key={panel.id} fallback={null}>
						<panel.Component mailboxId={mailboxId} collapsed={collapsed} onNavigate={onNavigate} />
					</Suspense>
				))}
				{/* Below every extension panel, including the mini calendar. */}
				{item(`/mail/${mailboxId}/settings`, "Settings", Settings, 0)}
				{item(`/mail/${mailboxId}/advanced`, "Advanced", SlidersHorizontal, 0, { dot: updateDot })}
			</div>

			<LabelDialog
				open={dialog !== null}
				onOpenChange={(open) => !open && setDialog(null)}
				label={dialog?.mode === "edit" ? dialog.label : undefined}
				onSubmit={async (input) => {
					if (dialog?.mode === "edit") await actions.updateLabel(dialog.label.id, input);
					else await actions.createLabel(input);
				}}
			/>
			<ConfirmDialog
				open={removing !== null}
				onOpenChange={(open) => !open && setRemoving(null)}
				title={`Remove "${removing?.name}"?`}
				description={
					sublabels
						? `The label and its ${sublabels} nested ${sublabels === 1 ? "label" : "labels"} are removed from every conversation. The conversations themselves aren't deleted.`
						: "The label is removed from every conversation. The conversations themselves aren't deleted."
				}
				confirmLabel="Remove"
				onConfirm={async () => {
					const label = removing!;
					try {
						await actions.deleteLabel(label.id);
						toast(`Label "${label.name}" removed.`);
						if (folder === label.id) navigate(`/mail/${mailboxId}/inbox`);
					} catch (err) {
						toast.error(`Couldn't remove label: ${(err as Error).message}`);
					}
				}}
			/>
		</nav>
	);
}
