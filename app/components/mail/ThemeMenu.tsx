import { Monitor, Moon, Sun } from "lucide-react";
import { Button } from "~/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import { type Theme, useTheme } from "~/lib/theme";

const OPTIONS = [
	{ value: "light", label: "Light", icon: Sun },
	{ value: "dark", label: "Dark", icon: Moon },
	{ value: "system", label: "System", icon: Monitor },
] as const satisfies readonly { value: Theme; label: string; icon: typeof Sun }[];

/**
 * Header theme switch. The trigger draws all three glyphs and CSS reveals the one
 * matching <html data-theme> (set before paint), so the icon is right immediately.
 */
export function ThemeMenu() {
	const { theme, setTheme } = useTheme();

	return (
		<DropdownMenu>
			<Tooltip>
				<TooltipTrigger asChild>
					<DropdownMenuTrigger asChild>
						<Button variant="ghost" size="icon-lg" className="rounded-full" aria-label="Theme">
							{OPTIONS.map(({ value, icon: Icon }) => (
								<Icon key={value} className={`theme-icon theme-icon-${value} size-5`} aria-hidden />
							))}
						</Button>
					</DropdownMenuTrigger>
				</TooltipTrigger>
				<TooltipContent>Theme</TooltipContent>
			</Tooltip>
			<DropdownMenuContent align="end" className="w-44">
				<DropdownMenuLabel>Appearance</DropdownMenuLabel>
				<DropdownMenuRadioGroup value={theme} onValueChange={(value) => setTheme(value as Theme)}>
					{OPTIONS.map(({ value, label, icon: Icon }) => (
						<DropdownMenuRadioItem key={value} value={value} className="gap-2">
							<Icon className="size-4" aria-hidden />
							{label}
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
