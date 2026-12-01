import type { Editor } from "@tiptap/react";
import { AlarmClock, CalendarDays, Eye, LayoutTemplate, type LucideIcon, MailX, Sparkles } from "lucide-react";
import { type ComponentType, lazy } from "react";
import type { EmailAddress } from "../../../shared/api";
import type { ExtensionId } from "../../../shared/extensions";
import type { MailboxContext } from "~/lib/mailbox-context";

export interface ExtensionSettingsProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

/** What a composer action's panel receives: the draft it is working on. */
export interface ComposerPanelProps {
	mailboxId: string;
	/** The compose window's key, which stays the same for the window's lifetime. */
	composerId: string;
	/** The message being replied to or forwarded. */
	parentMessageId?: string;
	subject: string;
	to: EmailAddress[];
	editor: Editor;
	onClose: () => void;
	/** Use the panel's subject when the draft has none yet. */
	onSubject: (subject: string) => void;
}

/**
 * A button in the composer footer that opens a panel above the editor.
 * The host owns the button and the open/closed state; the extension owns the panel.
 */
export interface ComposerAction {
	id: string;
	label: string;
	icon: LucideIcon;
	iconClassName?: string;
	Panel: ComponentType<ComposerPanelProps>;
}

/** What a thread action's panel receives. */
export interface ThreadPanelProps {
	mailboxId: string;
	threadId: string;
	onClose: () => void;
}

/** A button in the open conversation's header that opens a panel below it. */
export interface ThreadAction {
	id: string;
	label: string;
	icon: LucideIcon;
	iconClassName?: string;
	Panel: ComponentType<ThreadPanelProps>;
}

/** An extension's own page, linked from the sidebar. */
export interface ExtensionPage {
	label: string;
	icon: LucideIcon;
	Component: ComponentType<MailboxContext>;
}

/** What a panel at the bottom of the sidebar receives. */
export interface SidebarPanelProps {
	mailboxId: string;
	/** The sidebar is showing icons only, so there's no room for the panel. */
	collapsed: boolean;
	/** Called after following a link, to close the sidebar on a phone. */
	onNavigate?: () => void;
}

/** A panel an extension adds below the sidebar's links. */
export interface SidebarPanel {
	id: string;
	Component: ComponentType<SidebarPanelProps>;
}

export interface ExtensionUi {
	/** The launcher tile's icon, and its colour. */
	icon: LucideIcon;
	tone: string;
	/**
	 * Opened from the launcher. Loaded on first use, so an extension's settings
	 * code is not in the initial bundle.
	 */
	Settings: ComponentType<ExtensionSettingsProps>;
	composer?: ComposerAction[];
	thread?: ThreadAction[];
	page?: ExtensionPage;
	sidebar?: SidebarPanel[];
}

// Each extension's UI is loaded when first used, not when the app starts.
const AiSettingsDialog = lazy(() => import("./AiSettingsDialog").then((m) => ({ default: m.AiSettingsDialog })));
const TrackingSettingsDialog = lazy(() => import("./TrackingSettingsDialog").then((m) => ({ default: m.TrackingSettingsDialog })));
const TemplatesSettingsDialog = lazy(() => import("./TemplatesSettingsDialog").then((m) => ({ default: m.TemplatesSettingsDialog })));
const FollowUpsSettingsDialog = lazy(() => import("./FollowUpsSettingsDialog").then((m) => ({ default: m.FollowUpsSettingsDialog })));
const UnsubscribeSettingsDialog = lazy(() => import("./UnsubscribeSettingsDialog").then((m) => ({ default: m.UnsubscribeSettingsDialog })));
const CalendarSettingsDialog = lazy(() => import("./CalendarSettingsDialog").then((m) => ({ default: m.CalendarSettingsDialog })));
const ComposeAssist = lazy(() => import("./ai/ComposeAssist").then((m) => ({ default: m.ComposeAssist })));
const ThreadSummaryPanel = lazy(() => import("./ai/ThreadSummary").then((m) => ({ default: m.ThreadSummaryPanel })));
const TemplatesPanel = lazy(() => import("./templates/TemplatesPanel").then((m) => ({ default: m.TemplatesPanel })));
const TemplatesPage = lazy(() => import("./templates/TemplatesPage").then((m) => ({ default: m.TemplatesPage })));
const FollowUpPanel = lazy(() => import("./followups/FollowUpPanel").then((m) => ({ default: m.FollowUpPanel })));
const FollowUpsPage = lazy(() => import("./followups/FollowUpsPage").then((m) => ({ default: m.FollowUpsPage })));
const UnsubscribePanel = lazy(() => import("./unsubscribe/UnsubscribePanel").then((m) => ({ default: m.UnsubscribePanel })));
const UnsubscribePage = lazy(() => import("./unsubscribe/UnsubscribePage").then((m) => ({ default: m.UnsubscribePage })));
const CalendarPage = lazy(() => import("./calendar/CalendarPage").then((m) => ({ default: m.CalendarPage })));
const SidebarCalendar = lazy(() => import("./calendar/SidebarCalendar").then((m) => ({ default: m.SidebarCalendar })));

const VIOLET = "text-violet-600 dark:text-violet-400";
const AMBER = "text-amber-600 dark:text-amber-400";
const BLUE = "text-blue-600 dark:text-blue-400";
const ROSE = "text-rose-600 dark:text-rose-400";

/**
 * The browser side of every extension. `Record<ExtensionId, …>` means a new entry in
 * `shared/extensions.ts` doesn't type-check until its UI is here too.
 *
 * An extension adds its own surfaces here; the host renders whatever is listed, in
 * this order, and only while the extension is on and ready.
 */
export const EXTENSION_UI: Record<ExtensionId, ExtensionUi> = {
	ai: {
		icon: Sparkles,
		tone: "bg-gradient-to-br from-sky-500 via-violet-500 to-fuchsia-500 text-white",
		Settings: AiSettingsDialog,
		composer: [{ id: "assist", label: "Help me write", icon: Sparkles, iconClassName: VIOLET, Panel: ComposeAssist }],
		thread: [{ id: "summary", label: "Summarise", icon: Sparkles, iconClassName: VIOLET, Panel: ThreadSummaryPanel }],
	},
	tracking: {
		icon: Eye,
		tone: "bg-gradient-to-br from-emerald-500 to-teal-600 text-white",
		Settings: TrackingSettingsDialog,
	},
	templates: {
		icon: LayoutTemplate,
		tone: "bg-gradient-to-br from-amber-500 to-orange-600 text-white",
		Settings: TemplatesSettingsDialog,
		composer: [{ id: "templates", label: "Templates", icon: LayoutTemplate, iconClassName: AMBER, Panel: TemplatesPanel }],
		page: { label: "Templates", icon: LayoutTemplate, Component: TemplatesPage },
	},
	followups: {
		icon: AlarmClock,
		tone: "bg-gradient-to-br from-blue-500 to-indigo-600 text-white",
		Settings: FollowUpsSettingsDialog,
		composer: [{ id: "followup", label: "Follow up", icon: AlarmClock, iconClassName: BLUE, Panel: FollowUpPanel }],
		page: { label: "Follow-ups", icon: AlarmClock, Component: FollowUpsPage },
	},
	unsubscribe: {
		icon: MailX,
		tone: "bg-gradient-to-br from-rose-500 to-pink-600 text-white",
		Settings: UnsubscribeSettingsDialog,
		thread: [{ id: "unsubscribe", label: "Unsubscribe", icon: MailX, iconClassName: ROSE, Panel: UnsubscribePanel }],
		page: { label: "Unsubscribe", icon: MailX, Component: UnsubscribePage },
	},
	calendar: {
		icon: CalendarDays,
		tone: "bg-gradient-to-br from-teal-500 to-cyan-600 text-white",
		Settings: CalendarSettingsDialog,
		page: { label: "Calendar", icon: CalendarDays, Component: CalendarPage },
		sidebar: [{ id: "calendar", Component: SidebarCalendar }],
	},
};

/** Extensions in launcher order. */
const ids = () => Object.keys(EXTENSION_UI) as ExtensionId[];

/** Ready extensions' composer actions, in launcher order. */
export function composerActions(ready: ReadonlySet<ExtensionId>): ComposerAction[] {
	return ids().flatMap((id) => (ready.has(id) ? (EXTENSION_UI[id].composer ?? []) : []));
}

/** Ready extensions' conversation actions, in launcher order. */
export function threadActions(ready: ReadonlySet<ExtensionId>): ThreadAction[] {
	return ids().flatMap((id) => (ready.has(id) ? (EXTENSION_UI[id].thread ?? []) : []));
}

/** Ready extensions' own pages, linked from the sidebar. */
export function sidebarPages(ready: ReadonlySet<ExtensionId>): (ExtensionPage & { id: ExtensionId })[] {
	return ids().flatMap((id) => {
		const page = ready.has(id) ? EXTENSION_UI[id].page : undefined;
		return page ? [{ id, ...page }] : [];
	});
}

/** Ready extensions' panels for the bottom of the sidebar. */
export function sidebarPanels(ready: ReadonlySet<ExtensionId>): (SidebarPanel & { extension: ExtensionId })[] {
	return ids().flatMap((id) => (ready.has(id) ? (EXTENSION_UI[id].sidebar ?? []).map((panel) => ({ ...panel, extension: id })) : []));
}

/** The page an extension registered, if any. */
export function extensionPage(id: string): ExtensionPage | undefined {
	return EXTENSION_UI[id as ExtensionId]?.page;
}
