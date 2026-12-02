import { ChevronDown, Columns2, PanelRight, Rows2 } from "lucide-react";
import { Button } from "~/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "~/components/ui/dropdown-menu";
import { useMediaQuery } from "~/hooks/use-media-query";
import { setSplitView, SPLIT_VIEW_OPTIONS, SPLIT_VIEW_QUERY, type SplitView, useSplitView } from "~/lib/split-view";

const ICONS: Record<SplitView, typeof PanelRight> = {
	none: PanelRight,
	vertical: Columns2,
	horizontal: Rows2,
};

/** Chooses whether the conversation opens over the list, beside it or below it. */
export function SplitViewMenu() {
	const split = useSplitView();
	const wide = useMediaQuery(SPLIT_VIEW_QUERY);
	// A phone can only show one screen at a time.
	if (!wide) return null;
	const Icon = ICONS[split];
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="sm"
					className="gap-0.5 rounded-full px-1.5 text-muted-foreground"
					aria-label="Split view"
					title="Split view"
				>
					<Icon className="size-4" aria-hidden />
					<ChevronDown className="size-3" aria-hidden />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-44">
				<DropdownMenuRadioGroup value={split} onValueChange={(value) => setSplitView(value as SplitView)}>
					{SPLIT_VIEW_OPTIONS.map((option) => (
						<DropdownMenuRadioItem key={option.value} value={option.value}>
							{option.label}
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
