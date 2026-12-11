import { Placeholder } from "@tiptap/extensions";
import { type Editor, EditorContent, Extension, useEditor } from "@tiptap/react";
import Image from "@tiptap/extension-image";
import TextAlign from "@tiptap/extension-text-align";
import StarterKit from "@tiptap/starter-kit";
import {
	AlignCenter,
	AlignLeft,
	AlignRight,
	Bold,
	ImagePlus,
	IndentDecrease,
	IndentIncrease,
	Italic,
	Link2,
	List,
	ListOrdered,
	Quote,
	Redo2,
	RemoveFormatting,
	Strikethrough,
	Underline,
	Undo2,
} from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

interface RichEditorProps {
	initialHtml: string;
	onChange: (editor: Editor) => void;
	onReady: (editor: Editor) => void;
	onSubmit: () => void;
	autoFocus?: boolean;
	className?: string;
}

/** A paragraph attribute for indentation; email clients keep the inline margin. */
const Indent = Extension.create({
	name: "indent",
	addGlobalAttributes() {
		return [
			{
				types: ["paragraph"],
				attributes: {
					indent: {
						default: 0,
						parseHTML: (element) => Number(element.getAttribute("data-indent") ?? 0),
						renderHTML: (attributes) => {
							const level = Number(attributes.indent ?? 0);
							return level > 0 ? { "data-indent": level, style: `margin-left:${level * 2}em` } : {};
						},
					},
				},
			},
		];
	},
});

/** The message body editor. Content is HTML; only formatting that survives email clients is offered. */
export function RichEditor({ initialHtml, onChange, onReady, onSubmit, autoFocus, className }: RichEditorProps) {
	const editor = useEditor({
		immediatelyRender: false,
		shouldRerenderOnTransaction: true,
		extensions: [
			StarterKit.configure({
				heading: false,
				codeBlock: false,
				horizontalRule: false,
				link: { openOnClick: false, autolink: true, defaultProtocol: "https", HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" } },
			}),
			Placeholder.configure({ placeholder: "" }),
			TextAlign.configure({ types: ["paragraph"] }),
			Image.configure({ inline: true, allowBase64: false }),
			Indent,
		],
		content: initialHtml,
		autofocus: autoFocus ? "start" : false,
		editorProps: {
			attributes: {
				class: "prose-mail min-h-full px-4 py-2 text-sm outline-none",
				"aria-label": "Message body",
				role: "textbox",
				"aria-multiline": "true",
			},
			handleKeyDown: (_view, event) => {
				if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
					onSubmit();
					return true;
				}
				return false;
			},
		},
		onCreate: ({ editor }) => onReady(editor),
		onUpdate: ({ editor }) => onChange(editor),
	});

	return <EditorContent editor={editor} className={cn("min-h-0 flex-1 cursor-text overflow-y-auto", className)} />;
}

function ToolButton({
	label,
	active,
	onClick,
	disabled,
	children,
}: {
	label: string;
	active?: boolean;
	onClick: () => void;
	disabled?: boolean;
	children: React.ReactNode;
}) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					aria-label={label}
					aria-pressed={active}
					disabled={disabled}
					onMouseDown={(e) => e.preventDefault()}
					onClick={onClick}
					className={cn("rounded-sm", active && "bg-mail-active text-mail-active-foreground")}
				>
					{children}
				</Button>
			</TooltipTrigger>
			<TooltipContent>{label}</TooltipContent>
		</Tooltip>
	);
}

export function FormattingToolbar({
	editor,
	onUploadImage,
}: {
	editor: Editor | null;
	/** Uploads an image and returns a cid: URL, or null when the upload failed. */
	onUploadImage?: (file: File) => Promise<string | null>;
}) {
	const [linkOpen, setLinkOpen] = useState(false);
	const [linkValue, setLinkValue] = useState("");
	const [linkError, setLinkError] = useState<string | null>(null);
	const [uploading, setUploading] = useState(false);
	const imageInput = useRef<HTMLInputElement>(null);
	if (!editor) return null;
	const chain = () => editor.chain().focus();
	const openLink = () => {
		const previous = editor.getAttributes("link").href as string | undefined;
		setLinkValue(previous ?? "https://");
		setLinkError(null);
		setLinkOpen(true);
	};
	const applyLink = () => {
		const value = linkValue.trim();
		// An empty value removes the link, as before.
		if (!value || value === "https://") {
			chain().extendMarkRange("link").unsetLink().run();
			setLinkOpen(false);
			return;
		}
		if (/\s/.test(value)) {
			setLinkError("Links can't contain spaces.");
			return;
		}
		const email = /^[^@]+@[^@]+\.[^@]+$/.test(value);
		const href = email ? `mailto:${value}` : /^(https?:|mailto:)/i.test(value) ? value : `https://${value}`;
		try {
			new URL(href);
		} catch {
			setLinkError("Enter a web address, like example.com, or an email address.");
			return;
		}
		chain().extendMarkRange("link").setLink({ href }).run();
		setLinkOpen(false);
	};
	const insertImage = async (file: File) => {
		if (!onUploadImage) return;
		if (!file.type.startsWith("image/")) return;
		setUploading(true);
		try {
			const src = await onUploadImage(file);
			if (src) chain().setImage({ src, alt: file.name }).run();
		} finally {
			setUploading(false);
			if (imageInput.current) imageInput.current.value = "";
		}
	};
	const changeIndent = (delta: number) => {
		const current = Number(editor.getAttributes("paragraph").indent ?? 0);
		const next = Math.max(0, Math.min(6, current + delta));
		chain().updateAttributes("paragraph", { indent: next }).run();
	};
	return (
		<>
			<div role="toolbar" aria-label="Formatting" className="mx-3 mb-1 flex flex-wrap items-center gap-0.5 rounded-md border bg-muted/40 px-1 py-0.5 shadow-xs">
				<ToolButton label="Undo (Ctrl+Z)" onClick={() => chain().undo().run()} disabled={!editor.can().undo()}>
					<Undo2 />
				</ToolButton>
				<ToolButton label="Redo (Ctrl+Y)" onClick={() => chain().redo().run()} disabled={!editor.can().redo()}>
					<Redo2 />
				</ToolButton>
				<span className="mx-1 h-5 w-px bg-border" aria-hidden />
				<ToolButton label="Bold (Ctrl+B)" active={editor.isActive("bold")} onClick={() => chain().toggleBold().run()}>
					<Bold />
				</ToolButton>
				<ToolButton label="Italic (Ctrl+I)" active={editor.isActive("italic")} onClick={() => chain().toggleItalic().run()}>
					<Italic />
				</ToolButton>
				<ToolButton label="Underline (Ctrl+U)" active={editor.isActive("underline")} onClick={() => chain().toggleUnderline().run()}>
					<Underline />
				</ToolButton>
				<ToolButton label="Strikethrough" active={editor.isActive("strike")} onClick={() => chain().toggleStrike().run()}>
					<Strikethrough />
				</ToolButton>
				<span className="mx-1 h-5 w-px bg-border" aria-hidden />
				<ToolButton label="Insert link" active={editor.isActive("link")} onClick={openLink}>
					<Link2 />
				</ToolButton>
				{onUploadImage && (
					<>
						<ToolButton label="Insert image" onClick={() => imageInput.current?.click()} disabled={uploading}>
							<ImagePlus />
						</ToolButton>
						<input
							ref={imageInput}
							type="file"
							accept="image/*"
							className="hidden"
							onChange={(event) => {
								const file = event.target.files?.[0];
								if (file) void insertImage(file);
							}}
						/>
					</>
				)}
				<span className="mx-1 h-5 w-px bg-border" aria-hidden />
				<ToolButton label="Align left" active={editor.isActive({ textAlign: "left" })} onClick={() => chain().setTextAlign("left").run()}>
					<AlignLeft />
				</ToolButton>
				<ToolButton label="Align center" active={editor.isActive({ textAlign: "center" })} onClick={() => chain().setTextAlign("center").run()}>
					<AlignCenter />
				</ToolButton>
				<ToolButton label="Align right" active={editor.isActive({ textAlign: "right" })} onClick={() => chain().setTextAlign("right").run()}>
					<AlignRight />
				</ToolButton>
				<ToolButton label="Decrease indent" onClick={() => changeIndent(-1)}>
					<IndentDecrease />
				</ToolButton>
				<ToolButton label="Increase indent" onClick={() => changeIndent(1)}>
					<IndentIncrease />
				</ToolButton>
				<span className="mx-1 h-5 w-px bg-border" aria-hidden />
				<ToolButton label="Numbered list" active={editor.isActive("orderedList")} onClick={() => chain().toggleOrderedList().run()}>
					<ListOrdered />
				</ToolButton>
				<ToolButton label="Bulleted list" active={editor.isActive("bulletList")} onClick={() => chain().toggleBulletList().run()}>
					<List />
				</ToolButton>
				<ToolButton label="Quote" active={editor.isActive("blockquote")} onClick={() => chain().toggleBlockquote().run()}>
					<Quote />
				</ToolButton>
				<ToolButton label="Remove formatting" onClick={() => chain().unsetAllMarks().clearNodes().run()}>
					<RemoveFormatting />
				</ToolButton>
			</div>
			<Dialog
				open={linkOpen}
				onOpenChange={(open) => {
					setLinkOpen(open);
					if (!open) setLinkError(null);
				}}
			>
				<DialogContent className="sm:max-w-md">
					<form
						className="flex flex-col gap-4"
						onSubmit={(event) => {
							event.preventDefault();
							applyLink();
						}}
					>
						<DialogHeader>
							<DialogTitle>Insert link</DialogTitle>
							<DialogDescription>Leave the address empty to remove the link.</DialogDescription>
						</DialogHeader>
						<Input
							aria-label="Link address"
							value={linkValue}
							onChange={(event) => {
								setLinkValue(event.target.value);
								setLinkError(null);
							}}
							placeholder="https://example.com"
							autoFocus
							aria-invalid={!!linkError}
							aria-describedby={linkError ? "link-error" : undefined}
						/>
						{linkError && (
							<p id="link-error" role="alert" className="text-sm text-destructive">
								{linkError}
							</p>
						)}
						<DialogFooter>
							<Button type="button" variant="ghost" onClick={() => setLinkOpen(false)}>
								Cancel
							</Button>
							<Button type="submit">Apply link</Button>
						</DialogFooter>
					</form>
				</DialogContent>
			</Dialog>
		</>
	);
}
