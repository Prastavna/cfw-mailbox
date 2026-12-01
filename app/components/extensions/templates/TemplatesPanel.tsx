import { LayoutTemplate, Plus, X } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { TEMPLATE_LIMITS } from "../../../../shared/extensions";
import { fillTemplate, templateValues } from "../../../../shared/templates";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useContactFor } from "~/lib/address-book";
import { useSaveTemplates, useTemplates } from "~/lib/extensions";
import type { ComposerPanelProps } from "../registry";

const preview = (html: string) =>
	html
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 80);

/**
 * "Templates" in the composer: insert a saved message at the cursor, with the
 * recipient's details filled in, or keep the one you just wrote.
 */
export function TemplatesPanel({ mailboxId, subject, to, editor, onClose, onSubject }: ComposerPanelProps) {
	const { data, isPending, isError } = useTemplates();
	const save = useSaveTemplates();
	const first = to[0];
	const contact = useContactFor(mailboxId, first?.address ?? "");
	const values = templateValues(first, contact);
	const [naming, setNaming] = useState(false);
	const [name, setName] = useState("");
	const listId = useId();
	const list = data?.templates ?? [];

	const insert = (html: string, templateSubject: string) => {
		editor.chain().focus().insertContent(fillTemplate(html, values)).run();
		if (!subject.trim() && templateSubject) onSubject(templateSubject);
		onClose();
	};

	const keepCurrent = async (e: React.FormEvent) => {
		e.preventDefault();
		const trimmed = name.trim();
		if (!trimmed) return;
		if (list.length >= TEMPLATE_LIMITS.templates) {
			toast.error(`You can keep ${TEMPLATE_LIMITS.templates} templates. Delete one first.`);
			return;
		}
		try {
			await save.mutateAsync({
				templates: [...list, { id: crypto.randomUUID(), name: trimmed, subject, html: editor.getHTML(), updatedAt: Date.now() }],
			});
			toast(`Saved “${trimmed}” as a template.`);
			setNaming(false);
			setName("");
		} catch (err) {
			toast.error((err as Error).message);
		}
	};

	return (
		<div
			className="mx-3 mb-2 rounded-xl border border-amber-200 bg-amber-50/60 p-2 text-sm dark:border-amber-900 dark:bg-amber-950/30"
			role="group"
			aria-label="Templates"
			onKeyDown={(e) => {
				if (e.key === "Escape") {
					e.preventDefault();
					e.stopPropagation();
					onClose();
				}
			}}
		>
			<div className="flex items-center gap-2 px-1 pb-1.5 text-xs font-medium text-amber-800 dark:text-amber-300">
				<LayoutTemplate className="size-3.5" aria-hidden />
				<span className="flex-1">Insert a template</span>
				<button type="button" className="rounded-full p-0.5 hover:bg-foreground/10" onClick={onClose} aria-label="Close templates">
					<X className="size-3.5" />
				</button>
			</div>

			{isPending ? (
				<p className="px-1 py-2 text-xs text-muted-foreground">Loading…</p>
			) : isError ? (
				<p className="px-1 py-2 text-xs text-destructive">Couldn't load your templates.</p>
			) : list.length === 0 ? (
				<p className="px-1 py-2 text-xs text-muted-foreground">
					No templates yet. Save this message below, or add some from Templates in the sidebar.
				</p>
			) : (
				<ul id={listId} className="max-h-56 overflow-y-auto" aria-label="Your templates">
					{list.map((t) => (
						<li key={t.id}>
							<button
								type="button"
								className="flex w-full flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:outline-none"
								onClick={() => insert(t.html, t.subject)}
							>
								<span className="text-sm font-medium">{t.name}</span>
								<span className="truncate text-xs text-muted-foreground">{t.subject || preview(t.html) || "Empty template"}</span>
							</button>
						</li>
					))}
				</ul>
			)}

			<div className="mt-1 border-t pt-2">
				{naming ? (
					<form onSubmit={keepCurrent} className="flex items-center gap-1">
						<Input
							autoFocus
							value={name}
							onChange={(e) => setName(e.target.value)}
							maxLength={TEMPLATE_LIMITS.name}
							placeholder="Template name"
							aria-label="Template name"
							className="h-8 rounded-full"
						/>
						<Button type="submit" size="sm" className="rounded-full" disabled={!name.trim() || save.isPending}>
							Save
						</Button>
						<Button type="button" variant="ghost" size="sm" className="rounded-full" onClick={() => setNaming(false)}>
							Cancel
						</Button>
					</form>
				) : (
					<Button type="button" variant="ghost" size="sm" className="rounded-full" onClick={() => setNaming(true)}>
						<Plus aria-hidden /> Save this message as a template
					</Button>
				)}
				<p className="px-1 pt-1 text-[11px] text-muted-foreground">
					Fills in {"{{name}}"}, {"{{first}}"}, {"{{email}}"} and {"{{company}}"} from the first recipient.
				</p>
			</div>
		</div>
	);
}
