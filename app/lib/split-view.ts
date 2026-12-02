import { useSyncExternalStore } from "react";

/** How the conversation list and the open conversation share the screen. */
export type SplitView = "none" | "vertical" | "horizontal";

export const SPLIT_VIEW_OPTIONS: { value: SplitView; label: string }[] = [
	{ value: "none", label: "No split" },
	{ value: "vertical", label: "Vertical split" },
	{ value: "horizontal", label: "Horizontal split" },
];

export const SPLIT_VIEW_STORAGE_KEY = "cfw-mailbox:split-view";

/** Narrower than this, two panes are too cramped: split view falls back to one screen. */
export const SPLIT_VIEW_QUERY = "(min-width: 1024px)";

const listeners = new Set<() => void>();
let split: SplitView = "none";
let initialized = false;

function isSplit(value: string | null): value is SplitView {
	return value === "none" || value === "vertical" || value === "horizontal";
}

function readStored(): SplitView {
	try {
		const stored = localStorage.getItem(SPLIT_VIEW_STORAGE_KEY);
		return isSplit(stored) ? stored : "none";
	} catch {
		return "none";
	}
}

function init() {
	if (initialized || typeof window === "undefined") return;
	initialized = true;
	split = readStored();
	window.addEventListener("storage", (event) => {
		if (event.key !== SPLIT_VIEW_STORAGE_KEY && event.key !== null) return;
		const next = readStored();
		if (next === split) return;
		split = next;
		for (const listener of listeners) listener();
	});
}

function emit() {
	for (const listener of listeners) listener();
}

/** The stored choice. The server has no storage, so it renders "none" and the client catches up. */
export function useSplitView(): SplitView {
	return useSyncExternalStore(
		(listener) => {
			init();
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		() => {
			init();
			return split;
		},
		() => "none",
	);
}

export function setSplitView(next: SplitView) {
	init();
	try {
		localStorage.setItem(SPLIT_VIEW_STORAGE_KEY, next);
	} catch {
		// Storage unavailable (private mode); the choice still applies to this page.
	}
	split = next;
	emit();
}
