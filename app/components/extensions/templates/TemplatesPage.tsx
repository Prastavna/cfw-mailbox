import type { Editor } from "@tiptap/react";
import { LayoutTemplate, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { MessageTemplate } from "../../../../shared/extensions";
import { TEMPLATE_LIMITS } from "../../../../shared/extensions";
import { FormattingToolbar, RichEditor } from "~/components/mail/compose/RichEditor";
import { ConfirmDialog } from "~/components/mail/LabelDialog";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Skeleton } from "~/components/ui/skeleton";
import { useSaveTemplates, useTemplates } from "~/lib/extensions";
import { formatListDate } from "~/lib/format";
import type { MailboxContext } from "~/lib/mailbox-context";

const preview = (html: string) =>
	html
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ")
		.trim();

/** The sidebar page: the user's saved messages, and where they're kept up to date. */
export function TemplatesPage({ mailbox }: MailboxContext) {
	const { data, isPending, isError } = useTemplates();
	const save = useSaveTemplates();
	const [editing, setEditing] = useState<{ template?: MessageTemplate } | null>(null);
	const [deleting, setDeleting] = useState<MessageTemplate | null>(null);
	const templates = data?.templates ?? [];

	useEffect(() => {
		document.title = `Templates - ${mailbox.address} - Mail`;
	}, [mailbox.address]);

	const store = (templates: MessageTemplate[]) => save.mutateAsync({ templates });

	const remove = async (template: MessageTemplate) => {
		try {
			await store(templates.filter((t) => t.id !== template.id));
			toast(`Deleted “${template.name}”.`);
		} catch (err) {
			toast.error((err as Error).message);
		}
	};

	return (
		<div className="flex h-full flex-col">
			<div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
				<h1 className="mr-auto text-lg font-medium">
					Templates {data && <span className="text-sm font-normal text-muted-foreground">({templates.length})</span>}
				</h1>
				<Button onClick={() => setEditing({})} disabled={templates.length >= TEMPLATE_LIMITS.templates || save.isPending}>
					<Plus aria-hidden /> New template
				</Button>
			</div>

			<div className="min-h-0 flex-1 overflow-y-auto">
				{data && !data.enabled && (
					<p className="border-b bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
						Templates are off. Turn them on from the extensions menu to use them in the composer.
					</p>
				)}
				<p className="border-b px-4 py-2 text-xs text-muted-foreground">
					Insert these from the composer's Templates button. {"{{name}}"}, {"{{first}}"}, {"{{email}}"} and {"{{company}}"} are filled in from the
					first recipient.
				</p>

				{isPending ? (
					<div className="flex flex-col gap-2 p-4">
						<Skeleton className="h-14 w-full rounded-xl" />
						<Skeleton className="h-14 w-full rounded-xl" />
					</div>
				) : isError ? (
					<p className="p-6 text-center text-sm text-destructive">Couldn't load your templates.</p>
				) : templates.length === 0 ? (
					<div className="p-10 text-center">
						<LayoutTemplate className="mx-auto mb-3 size-8 text-muted-foreground" aria-hidden />
						<p className="text-sm font-medium">No templates yet</p>
						<p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">Save a message you write often, then insert it from the composer in one click.</p>
						<Button className="mt-4" onClick={() => setEditing({})}>
							<Plus aria-hidden /> New template
						</Button>
					</div>
				) : (
					<ul className="divide-y">
						{templates.map((t) => (
							<li key={t.id} className="flex items-start gap-3 px-4 py-3 hover:bg-mail-hover/60">
								<span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300">
									<LayoutTemplate className="size-4" aria-hidden />
								</span>
								<div className="min-w-0 flex-1">
									<p className="truncate text-sm font-medium">{t.name}</p>
									<p className="truncate text-xs text-muted-foreground">{t.subject || "No subject"}</p>
									<p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{preview(t.html).slice(0, 160) || "Empty message"}</p>
									<p className="mt-1 text-[11px] text-muted-foreground">Updated {formatListDate(t.updatedAt)}</p>
								</div>
								<div className="flex shrink-0 items-center gap-1">
									<Button variant="ghost" size="icon-sm" className="rounded-full" onClick={() => setEditing({ template: t })} aria-label={`Edit ${t.name}`}>
										<Pencil className="size-4" />
									</Button>
									<Button variant="ghost" size="icon-sm" className="rounded-full" onClick={() => setDeleting(t)} aria-label={`Delete ${t.name}`}>
										<Trash2 className="size-4" />
									</Button>
								</div>
							</li>
						))}
					</ul>
				)}
			</div>

			<Dialog open={!!editing} onOpenChange={(open) => !open && setEditing(null)}>
				<DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
					{editing && (
						<TemplateForm
							key={editing.template?.id ?? "new"}
							template={editing.template}
							onSave={async (template) => {
								const next = editing.template ? templates.map((t) => (t.id === template.id ? template : t)) : [...templates, template];
								await store(next);
								toast(editing.template ? `Saved “${template.name}”.` : `Created “${template.name}”.`);
								setEditing(null);
							}}
							onCancel={() => setEditing(null)}
						/>
					)}
				</DialogContent>
			</Dialog>

			<ConfirmDialog
				open={!!deleting}
				onOpenChange={(open) => !open && setDeleting(null)}
				title="Delete this template?"
				description={<>“{deleting?.name}” will be gone for good. Messages you already sent are not affected.</>}
				confirmLabel="Delete"
				onConfirm={() => deleting && void remove(deleting)}
			/>
		</div>
	);
}

function TemplateForm({ template, onSave, onCancel }: { template?: MessageTemplate; onSave: (template: MessageTemplate) => Promise<void>; onCancel: () => void }) {
	const [name, setName] = useState(template?.name ?? "");
	const [subject, setSubject] = useState(template?.subject ?? "");
	const [html, setHtml] = useState(template?.html ?? "");
	const [editor, setEditor] = useState<Editor | null>(null);
	const [saving, setSaving] = useState(false);

	const submit = async (e?: React.FormEvent) => {
		e?.preventDefault();
		if (!name.trim() || saving) return;
		setSaving(true);
		try {
			await onSave({
				id: template?.id ?? crypto.randomUUID(),
				name: name.trim(),
				subject: subject.trim(),
				html,
				updatedAt: Date.now(),
			});
		} catch (err) {
			toast.error((err as Error).message);
			setSaving(false);
		}
	};

	return (
		<form onSubmit={submit} className="flex flex-col gap-4">
			<DialogHeader>
				<DialogTitle>{template ? "Edit template" : "New template"}</DialogTitle>
				<DialogDescription>Write it the way you'd write a message. Placeholders are filled in when you insert it.</DialogDescription>
			</DialogHeader>

			<div className="flex flex-col gap-1.5">
				<Label htmlFor="template-name">Name</Label>
				<Input
					id="template-name"
					autoFocus
					value={name}
					onChange={(e) => setName(e.target.value)}
					maxLength={TEMPLATE_LIMITS.name}
					placeholder="e.g. Meeting follow-up"
					required
				/>
			</div>

			<div className="flex flex-col gap-1.5">
				<Label htmlFor="template-subject">Subject</Label>
				<Input
					id="template-subject"
					value={subject}
					onChange={(e) => setSubject(e.target.value)}
					maxLength={TEMPLATE_LIMITS.subject}
					placeholder="Used only when the draft has no subject"
				/>
			</div>

			<div className="flex flex-col gap-1.5">
				<Label>Message</Label>
				<div className="flex h-60 flex-col overflow-hidden rounded-md border">
					<FormattingToolbar editor={editor} />
					<RichEditor
						initialHtml={template?.html ?? ""}
						onChange={(e) => setHtml(e.getHTML())}
						onReady={(e) => {
							setEditor(e);
							setHtml(e.getHTML());
						}}
						onSubmit={() => void submit()}
					/>
				</div>
				<p className="text-xs text-muted-foreground">
					{"{{name}}"}, {"{{first}}"}, {"{{email}}"} and {"{{company}}"} come from the first recipient and your address book.
				</p>
			</div>

			<DialogFooter>
				<Button type="button" variant="ghost" onClick={onCancel}>
					Cancel
				</Button>
				<Button type="submit" disabled={!name.trim() || saving}>
					{saving ? "Saving…" : template ? "Save" : "Create"}
				</Button>
			</DialogFooter>
		</form>
	);
}
