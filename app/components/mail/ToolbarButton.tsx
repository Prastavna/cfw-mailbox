import type { ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

/** A round icon button with a tooltip and a pressed state, for the composer's footer. */
export function ToolbarButton({
	label,
	onClick,
	pressed,
	disabled,
	children,
}: {
	label: string;
	onClick: () => void;
	pressed?: boolean;
	disabled?: boolean;
	children: ReactNode;
}) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					aria-label={label}
					aria-pressed={pressed}
					disabled={disabled}
					onClick={onClick}
					className={cn("rounded-full [&_svg]:size-[18px]", pressed && "bg-mail-active text-mail-active-foreground")}
				>
					{children}
				</Button>
			</TooltipTrigger>
			<TooltipContent>{label}</TooltipContent>
		</Tooltip>
	);
}
