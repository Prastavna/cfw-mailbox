import type { ExtensionId } from "../../../shared/extensions";
import { EXTENSION_UI } from "./registry";

/** Opens the settings of whichever extension the launcher picked, without listing them here. */
export function ExtensionHost({ active, onOpenChange }: { active: ExtensionId | null; onOpenChange: (id: ExtensionId | null) => void }) {
	return (
		<>
			{(Object.keys(EXTENSION_UI) as ExtensionId[]).map((id) => {
				const { Settings } = EXTENSION_UI[id];
				return <Settings key={id} open={active === id} onOpenChange={(open) => onOpenChange(open ? id : null)} />;
			})}
		</>
	);
}
