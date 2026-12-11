/**
 * Extensions are optional features each user turns on for themselves, from the
 * apps launcher in the top bar. They're off until a user enables them, and an
 * extension that's off adds nothing to the interface and refuses its API calls.
 */

import type { EmailAddress } from "./api";

/** Every extension the app knows about, in launcher order. Adding one starts here. */
export const EXTENSIONS = {
	ai: {
		name: "AI Assistant",
		description: "Summarise conversations, draft replies, rewrite text and ask questions about your mail, with your own AI provider.",
	},
	tracking: {
		name: "Open Tracking",
		description: "See when someone fetches an image in a message you send. Approximate: mail apps and privacy proxies can fetch or block images for you.",
	},
	templates: {
		name: "Templates",
		description: "Save messages you send often and drop them into a draft, with the recipient's name filled in.",
	},
	followups: {
		name: "Follow-ups",
		description: "Set a reminder when you send, and get the conversation back if nobody replies in a few days.",
	},
	unsubscribe: {
		name: "Unsubscribe",
		description: "Find a newsletter's unsubscribe link in the message itself, and use one-click where the sender supports it.",
	},
	calendar: {
		name: "Calendar",
		description: "A personal calendar in the sidebar: add events and see your month at a glance.",
	},
} as const satisfies Record<string, { name: string; description: string }>;

/** Derived, so a new entry above is a new ID everywhere (and every switch must handle it). */
export type ExtensionId = keyof typeof EXTENSIONS;

export interface ExtensionInfo {
	id: ExtensionId;
	name: string;
	description: string;
	enabled: boolean;
	/** Whether the extension has what it needs to run (for AI: a provider, key and model). */
	ready: boolean;
}

// ---- Open Tracking ----------------------------------------------------------

export interface TrackingSettings {
	enabled: boolean;
	/** Preselect the composer toggle for new drafts. */
	trackByDefault: boolean;
	/** The server has TRACKING_SECRET. */
	ready: boolean;
}

export type TrackingSettingsUpdate = Partial<Pick<TrackingSettings, "enabled" | "trackByDefault">>;

// ---- Templates --------------------------------------------------------------

export interface MessageTemplate {
	id: string;
	name: string;
	/** Used for a new message when the draft has no subject yet. Empty to keep the draft's. */
	subject: string;
	/** HTML, like a draft body. */
	html: string;
	updatedAt: number;
}

export interface TemplatesSettings {
	enabled: boolean;
	templates: MessageTemplate[];
}

export interface TemplatesSettingsUpdate {
	enabled?: boolean;
	templates?: MessageTemplate[];
}

export const TEMPLATE_LIMITS = {
	templates: 100,
	name: 80,
	subject: 200,
	/** HTML characters. */
	html: 100_000,
	/** The whole settings row, so a hundred full templates can't outgrow storage. */
	bytes: 256_000,
} as const;

// ---- Follow-ups -------------------------------------------------------------

/** The reminder choices in the composer. */
export const FOLLOW_UP_DAYS = [2, 3, 7] as const;

export interface FollowUp {
	id: string;
	mailboxId: string;
	threadId: string;
	/** The message that was sent when the reminder was set. Undoing the send removes it. */
	draftId: string;
	/** When to nudge (ms since epoch). */
	dueAt: number;
	/** When the reminder was set (ms since epoch); replies before this don't count. */
	createdAt: number;
}

/** A follow-up with just enough of its conversation to show it in the list. */
export interface FollowUpStatus extends FollowUp {
	/** The conversation's subject now; null if it has been deleted. */
	subject: string | null;
	/** Someone other than this mailbox has written since the reminder was set. */
	replied: boolean;
}

export interface FollowUpsSettings {
	enabled: boolean;
	followUps: FollowUp[];
}

export interface FollowUpsSettingsUpdate {
	enabled?: boolean;
	followUps?: FollowUp[];
}

export const FOLLOW_UP_LIMITS = {
	followUps: 200,
	/** How far ahead a reminder can be pushed, to keep an old client from storing nonsense. */
	days: 400,
} as const;

// ---- Unsubscribe ------------------------------------------------------------

export interface UnsubscribeInfo {
	/** The message the link was read from. */
	messageId: string;
	/** Who sent it, so the panel can name them. */
	sender: EmailAddress;
	/** The mailing list's ID, when the message declares one. */
	listId: string | null;
	/** A page that unsubscribes in the browser. */
	url: string | null;
	/** RFC 8058 one-click is offered: an https target and the Post header. */
	oneClick: boolean;
	/** An address to write to instead, when the sender offers that. */
	mailto: string | null;
}

export interface UnsubscribedSender {
	id: string;
	address: string;
	name: string;
	/** When the one-click request was made (ms since epoch). */
	at: number;
}

export interface UnsubscribeSettings {
	enabled: boolean;
	history: UnsubscribedSender[];
}

export interface UnsubscribeSettingsUpdate {
	enabled?: boolean;
}

export const UNSUBSCRIBE_LIMITS = {
	history: 200,
	/** How much of the raw message is read: headers only, with room for folding. */
	headerBytes: 64 * 1024,
	/** The sender's endpoint must answer within this. */
	timeoutMs: 8000,
} as const;

// ---- Calendar ---------------------------------------------------------------

export interface CalendarEvent {
	id: string;
	/** Local date, YYYY-MM-DD: the day it belongs to on your wall. */
	date: string;
	/** 24-hour HH:MM, or null for an all-day event. */
	time: string | null;
	title: string;
	note: string;
	createdAt: number;
	/** The invite's UID, when the event came from a calendar invitation. */
	uid?: string;
}

export interface CalendarSettings {
	enabled: boolean;
	/** Show a mini month, with today's events, at the bottom of the sidebar. */
	sidebar: boolean;
	events: CalendarEvent[];
}

export interface CalendarSettingsUpdate {
	enabled?: boolean;
	sidebar?: boolean;
	events?: CalendarEvent[];
}

export const CALENDAR_LIMITS = {
	events: 500,
	title: 120,
	note: 1000,
	/** The whole settings row. */
	bytes: 256_000,
} as const;

// ---- AI Assistant -----------------------------------------------------------

export const AI_PROVIDERS = {
	anthropic: {
		label: "Anthropic",
		needsKey: true,
		needsBaseUrl: false,
		defaultModel: "claude-sonnet-5-5",
		keyUrl: "https://console.anthropic.com/settings/keys",
		keyPlaceholder: "sk-ant-…",
	},
	openai: {
		label: "OpenAI",
		needsKey: true,
		needsBaseUrl: false,
		defaultModel: "gpt-5-mini",
		keyUrl: "https://platform.openai.com/api-keys",
		keyPlaceholder: "sk-…",
	},
	google: {
		label: "Google Gemini",
		needsKey: true,
		needsBaseUrl: false,
		defaultModel: "gemini-2.5-flash",
		keyUrl: "https://aistudio.google.com/apikey",
		keyPlaceholder: "AIza…",
	},
	"openai-compatible": {
		label: "OpenAI-compatible",
		needsKey: false,
		needsBaseUrl: true,
		defaultModel: "",
		keyUrl: null,
		keyPlaceholder: "Optional for local servers",
	},
	"workers-ai": {
		label: "Workers AI",
		needsKey: false,
		needsBaseUrl: false,
		defaultModel: "@cf/zai-org/glm-4.7-flash",
		keyUrl: null,
		keyPlaceholder: "",
	},
} as const;

export type AiProvider = keyof typeof AI_PROVIDERS;
export const AI_PROVIDER_IDS = Object.keys(AI_PROVIDERS) as AiProvider[];

/** What the browser sees. The API key itself never leaves the server. */
export interface AiSettings {
	enabled: boolean;
	provider: AiProvider;
	model: string;
	/** For OpenAI-compatible servers (OpenRouter, Groq, Together, Ollama, LM Studio…). */
	baseUrl: string | null;
	hasKey: boolean;
	/** The key's last characters, to recognise it. */
	keyHint: string | null;
	/** Whether the server can store API keys (it needs the ENCRYPTION_KEY secret). */
	canStoreKeys: boolean;
}

export interface AiSettingsUpdate {
	enabled?: boolean;
	provider?: AiProvider;
	model?: string;
	baseUrl?: string | null;
	/** A new key; null removes the stored one; leave out to keep it. */
	apiKey?: string | null;
}

export interface AiModelOption {
	id: string;
	name: string;
}

export const REWRITE_MODES = {
	proofread: "Fix spelling and grammar",
	shorten: "Shorten",
	elaborate: "Elaborate",
	formal: "More formal",
	friendly: "More friendly",
} as const;

export type RewriteMode = keyof typeof REWRITE_MODES;

export interface AiWriteRequest {
	/** What the message should say. */
	instructions: string;
	/** The message being replied to or forwarded, for context. */
	parentMessageId?: string;
	subject?: string;
	to?: string[];
	/** What's already in the body, to continue or rework it. */
	current?: string;
}

export interface AiRewriteRequest {
	text: string;
	mode?: RewriteMode;
	/** Free-form instead of a mode, e.g. "translate to French". */
	instructions?: string;
}

/** What the chat's tools return, so the panel can link to the conversations they found. */
export interface AiThreadHit {
	threadId: string;
	subject: string;
	from: string;
	date: string;
	snippet: string;
	unread: boolean;
}

export const AI_LIMITS = {
	instructionsChars: 2000,
	rewriteChars: 20_000,
	chatMessages: 40,
	/** Longest single chat message, whichever role wrote it. */
	chatChars: 4000,
	/** Longest whole history forwarded to a provider in one request. */
	chatTotalChars: 24_000,
	/** Most tokens one assistant answer may produce per model call. */
	chatOutputTokens: 1024,
} as const;
