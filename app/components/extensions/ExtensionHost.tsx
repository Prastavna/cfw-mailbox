import { Suspense, useEffect, useState } from "react";
import type { ExtensionId } from "../../../shared/extensions";
import { EXTENSION_UI } from "./registry";

/**
 * Opens the settings of whichever extension the launcher picked, without listing them.
 * Settings are lazily loaded, so nothing here is fetched until a tile is clicked;
 * once loaded the dialog stays mounted, which lets it animate closed.
 */
export function ExtensionHost({ active, onOpenChange }: { active: ExtensionId | null; onOpenChange: (id: ExtensionId | null) => void }) {
	const [shown, setShown] = useState<ExtensionId | null>(active);
	useEffect(() => {
		if (active) setShown(active);
	}, [active]);
	if (!shown) return null;
	const { Settings } = EXTENSION_UI[shown];
	return (
		<Suspense fallback={null}>
			<Settings open={active === shown} onOpenChange={(open) => onOpenChange(open ? shown : null)} />
		</Suspense>
	);
}
