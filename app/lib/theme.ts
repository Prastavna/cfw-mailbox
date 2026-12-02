import { useSyncExternalStore } from "react";

/** The user's choice: an explicit scheme, or follow the OS. */
export type Theme = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "cfw-mailbox:theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";

/** Chrome colour per scheme; the browser/PWA paint it around the page. Mirrors app.css. */
export const THEME_COLORS: Record<ResolvedTheme, string> = {
	light: "#f6f8fc",
	dark: "#111214",
};

const listeners = new Set<() => void>();
let theme: Theme = "system";
let initialized = false;
let media: MediaQueryList | undefined;

function readStored(): Theme {
	try {
		const stored = localStorage.getItem(THEME_STORAGE_KEY);
		return stored === "light" || stored === "dark" ? stored : "system";
	} catch {
		return "system";
	}
}

function mediaQuery(): MediaQueryList | undefined {
	if (typeof window === "undefined") return undefined;
	media ??= window.matchMedia(DARK_QUERY);
	return media;
}

function resolved(current: Theme): ResolvedTheme {
	if (current !== "system") return current;
	return mediaQuery()?.matches ? "dark" : "light";
}

/**
 * Puts the current theme on <html> so CSS (`:root` / `.dark`) and `dark:` utilities
 * pick it up, and repaints the browser chrome to match.
 */
function apply() {
	const root = document.documentElement;
	const scheme = resolved(theme);
	root.classList.toggle("dark", scheme === "dark");
	root.dataset.theme = theme;
	let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
	if (!meta) {
		meta = document.createElement("meta");
		meta.name = "theme-color";
		document.head.appendChild(meta);
	}
	meta.content = THEME_COLORS[scheme];
}

function emit() {
	for (const listener of listeners) listener();
}

/** Reads the stored choice and starts tracking the OS and other tabs. Idempotent. */
function init() {
	if (initialized || typeof window === "undefined") return;
	initialized = true;
	theme = readStored();
	apply();

	mediaQuery()?.addEventListener("change", () => {
		// The choice stays "system"; only what it resolves to changes.
		if (theme === "system") apply();
	});

	window.addEventListener("storage", (event) => {
		if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
		const next = readStored();
		if (next === theme) return;
		theme = next;
		apply();
		emit();
	});
}

function subscribe(listener: () => void) {
	init();
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function getSnapshot(): Theme {
	init();
	return theme;
}

/** The server has no storage or OS: render as "system" and let the pre-paint script correct it. */
function getServerSnapshot(): Theme {
	return "system";
}

export function setTheme(next: Theme) {
	init();
	try {
		localStorage.setItem(THEME_STORAGE_KEY, next);
	} catch {
		// Storage unavailable (private mode); the choice still applies to this page.
	}
	theme = next;
	apply();
	emit();
}

function subscribeSystem(listener: () => void) {
	const query = mediaQuery();
	query?.addEventListener("change", listener);
	return () => query?.removeEventListener("change", listener);
}

function systemDark() {
	return mediaQuery()?.matches ?? false;
}

/** The chosen setting, what it currently resolves to, and a setter. */
export function useTheme(): { theme: Theme; resolved: ResolvedTheme; setTheme: (next: Theme) => void } {
	const chosen = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
	const dark = useSyncExternalStore(subscribeSystem, systemDark, () => false);
	return { theme: chosen, resolved: chosen === "system" ? (dark ? "dark" : "light") : chosen, setTheme };
}

/**
 * Runs in <head> before the body paints: applies the stored theme without waiting
 * for hydration, so a dark-theme reload never flashes white. Inline scripts are
 * allowed by the page's nonce-based CSP (see root.tsx).
 */
export function themeInitScript(): string {
	return (
		"(function(){try{" +
		`var t=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});` +
		'if(t!=="light"&&t!=="dark")t="system";' +
		`var d=t==="dark"||(t==="system"&&matchMedia(${JSON.stringify(DARK_QUERY)}).matches);` +
		'var e=document.documentElement;' +
		'e.classList.toggle("dark",d);e.dataset.theme=t;' +
		'var m=document.querySelector(\'meta[name="theme-color"]\');' +
		'if(!m){m=document.createElement("meta");m.setAttribute("name","theme-color");document.head.appendChild(m)}' +
		`m.content=d?${JSON.stringify(THEME_COLORS.dark)}:${JSON.stringify(THEME_COLORS.light)}` +
		"}catch(_){}})()"
	);
}
