import { Eye, Sparkles } from "lucide-react";
import type { ComponentType } from "react";
import type { ExtensionId } from "../../../shared/extensions";
import { AiSettingsDialog } from "./AiSettingsDialog";
import { TrackingSettingsDialog } from "./TrackingSettingsDialog";

export interface ExtensionSettingsProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

export interface ExtensionUi {
	/** The launcher tile's icon, and its colour. */
	icon: typeof Sparkles;
	tone: string;
	/** What opens when the user picks the extension in the launcher. */
	Settings: ComponentType<ExtensionSettingsProps>;
}

/**
 * The browser side of every extension. `Record<ExtensionId, …>` means a new entry in
 * `shared/extensions.ts` doesn't type-check until its UI is here too.
 */
export const EXTENSION_UI: Record<ExtensionId, ExtensionUi> = {
	ai: { icon: Sparkles, tone: "bg-gradient-to-br from-sky-500 via-violet-500 to-fuchsia-500 text-white", Settings: AiSettingsDialog },
	tracking: { icon: Eye, tone: "bg-gradient-to-br from-emerald-500 to-teal-600 text-white", Settings: TrackingSettingsDialog },
};
