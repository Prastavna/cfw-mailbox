import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "~/lib/utils";

export type SplitOrientation = "vertical" | "horizontal";

interface SplitPaneProps {
	/** Vertical: list on the left. Horizontal: list on top. */
	mode: SplitOrientation;
	list: React.ReactNode;
	pane: React.ReactNode;
}

const STORAGE_PREFIX = "cfw-mailbox:split-size:";

/** The list never gets smaller than this, and never squeezes the reading pane below its own minimum. */
const MIN_LIST: Record<SplitOrientation, number> = { vertical: 300, horizontal: 140 };
const MIN_READING_PANE: Record<SplitOrientation, number> = { vertical: 320, horizontal: 260 };
const MAX_LIST: Record<SplitOrientation, number> = { vertical: 640, horizontal: 560 };

/** The share of the space the list takes before anyone drags. */
const DEFAULT_RATIO: Record<SplitOrientation, number> = { vertical: 0.34, horizontal: 0.45 };

const KEY_STEP = 16;
const KEY_STEP_LARGE = 64;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

function readStored(mode: SplitOrientation): number | null {
	try {
		const value = Number(localStorage.getItem(STORAGE_PREFIX + mode));
		return Number.isFinite(value) && value > 0 ? value : null;
	} catch {
		return null;
	}
}

function writeStored(mode: SplitOrientation, size: number | null) {
	try {
		const key = STORAGE_PREFIX + mode;
		if (size === null) localStorage.removeItem(key);
		else localStorage.setItem(key, String(Math.round(size)));
	} catch {
		// Storage unavailable; the size still applies to this page.
	}
}

/**
 * The two panes of split view, with a draggable divider between them. The divider is a real
 * separator for assistive technology: arrow keys move it, Home/End jump to the limits, and a
 * double-click returns to the default share.
 */
export function SplitPane({ mode, list, pane }: SplitPaneProps) {
	const vertical = mode === "vertical";
	const containerRef = useRef<HTMLDivElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const [total, setTotal] = useState(0);
	const [size, setSize] = useState<number | null>(null);
	const [dragging, setDragging] = useState(false);
	const drag = useRef<{ from: number; start: number } | null>(null);
	const sizeRef = useRef<number | null>(null);
	const loaded = useRef(false);

	const apply = useCallback((next: number | null) => {
		sizeRef.current = next;
		setSize(next);
	}, []);

	const min = MIN_LIST[mode];
	const max = Math.max(min, total ? Math.min(MAX_LIST[mode], total - MIN_READING_PANE[mode]) : MAX_LIST[mode]);
	const preferred = vertical ? clamp(total * DEFAULT_RATIO.vertical, 360, 480) : total * DEFAULT_RATIO.horizontal;
	const defaultSize = total ? clamp(preferred, min, max) : null;
	const shown = size ?? defaultSize;

	// Track the space available, so the limits follow the window and the sidebar.
	useEffect(() => {
		const el = containerRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(([entry]) => {
			setTotal(vertical ? entry.contentRect.width : entry.contentRect.height);
		});
		observer.observe(el);
		return () => observer.disconnect();
	}, [vertical]);

	// Apply the remembered size once the container has been measured.
	useEffect(() => {
		if (!total || loaded.current) return;
		loaded.current = true;
		const stored = readStored(mode);
		if (stored !== null) apply(clamp(stored, min, max));
	}, [total, mode, min, max, apply]);

	// Keep a dragged size inside the limits when the window or sidebar changes.
	useEffect(() => {
		if (sizeRef.current === null) return;
		const next = clamp(sizeRef.current, min, max);
		if (next !== sizeRef.current) apply(next);
	}, [min, max, apply]);

	const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
		if (event.button !== 0 || !listRef.current) return;
		const box = listRef.current.getBoundingClientRect();
		const from = vertical ? box.width : box.height;
		apply(from);
		drag.current = { from, start: vertical ? event.clientX : event.clientY };
		setDragging(true);
		event.currentTarget.setPointerCapture(event.pointerId);
		event.preventDefault();
	};

	const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => {
		const current = drag.current;
		if (!current) return;
		const delta = (vertical ? event.clientX : event.clientY) - current.start;
		apply(clamp(current.from + delta, min, max));
	};

	const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
		if (!drag.current) return;
		drag.current = null;
		setDragging(false);
		if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
		writeStored(mode, sizeRef.current);
	};

	const nudge = (event: React.KeyboardEvent<HTMLDivElement>) => {
		const box = listRef.current?.getBoundingClientRect();
		const current = sizeRef.current ?? (box ? (vertical ? box.width : box.height) : (defaultSize ?? min));
		const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
		const decrease = vertical ? "ArrowLeft" : "ArrowUp";
		const increase = vertical ? "ArrowRight" : "ArrowDown";
		let next: number | undefined;
		if (event.key === decrease) next = current - step;
		else if (event.key === increase) next = current + step;
		else if (event.key === "Home") next = min;
		else if (event.key === "End") next = max;
		if (next === undefined) return;
		event.preventDefault();
		apply(clamp(next, min, max));
		writeStored(mode, sizeRef.current);
	};

	const reset = () => {
		apply(null);
		writeStored(mode, null);
	};

	return (
		<div ref={containerRef} className={cn("flex h-full min-h-0", vertical ? "flex-row" : "flex-col")}>
			<div
				ref={listRef}
				style={size === null ? undefined : vertical ? { width: size } : { height: size }}
				className={cn("min-h-0 min-w-0 shrink-0", vertical ? "w-[clamp(360px,34%,480px)]" : "h-[45%]")}
			>
				{list}
			</div>

			<div
				role="separator"
				aria-orientation={vertical ? "vertical" : "horizontal"}
				aria-label="Resize conversation list"
				title="Drag to resize · double-click to reset"
				aria-valuemin={Math.round(min)}
				aria-valuemax={Math.round(max)}
				aria-valuenow={shown === null ? undefined : Math.round(shown)}
				tabIndex={0}
				onPointerDown={startDrag}
				onPointerMove={moveDrag}
				onPointerUp={endDrag}
				onPointerCancel={endDrag}
				onKeyDown={nudge}
				onDoubleClick={reset}
				className={cn(
					"group relative z-10 flex shrink-0 touch-none items-center justify-center outline-none",
					vertical ? "w-2 cursor-col-resize" : "h-2 cursor-row-resize",
					"focus-visible:bg-primary/10",
				)}
			>
				<span
					aria-hidden
					className={cn(
						"absolute bg-border transition-colors",
						vertical ? "inset-y-0 left-1/2 w-px -translate-x-1/2" : "inset-x-0 top-1/2 h-px -translate-y-1/2",
						dragging && "bg-primary/60",
					)}
				/>
				<span
					aria-hidden
					className={cn(
						"relative rounded-full bg-muted-foreground/40 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100",
						vertical ? "h-8 w-1" : "h-1 w-8",
						dragging && "bg-primary opacity-100",
					)}
				/>
			</div>

			<div className="min-h-0 min-w-0 flex-1">{pane}</div>
		</div>
	);
}
