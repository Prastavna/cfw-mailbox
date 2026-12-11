import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiError } from "../../shared/api";
import type {
	AiModelOption,
	AiSettings,
	AiSettingsUpdate,
	CalendarSettings,
	CalendarSettingsUpdate,
	ExtensionId,
	ExtensionInfo,
	FollowUpsSettings,
	FollowUpsSettingsUpdate,
	FollowUpStatus,
	TemplatesSettings,
	TemplatesSettingsUpdate,
	TrackingSettings,
	TrackingSettingsUpdate,
	UnsubscribeInfo,
	UnsubscribeSettings,
	UnsubscribeSettingsUpdate,
} from "../../shared/extensions";
import { ApiRequestError, apiFetch, apiUrl } from "./api";
import { API_REDIRECT, handleExpiredSession, isSessionExpired } from "./session";

export const extensionKeys = {
	all: ["extensions"] as const,
	ai: ["extensions", "ai"] as const,
	aiModels: ["extensions", "ai", "models"] as const,
	tracking: ["extensions", "tracking"] as const,
	templates: ["extensions", "templates"] as const,
	followups: ["extensions", "followups"] as const,
	followUpStatus: (mailboxId: string) => ["extensions", "followups", "status", mailboxId] as const,
	unsubscribe: ["extensions", "unsubscribe"] as const,
	unsubscribeInfo: (mailboxId: string, threadId: string) => ["extensions", "unsubscribe", "info", mailboxId, threadId] as const,
	calendar: ["extensions", "calendar"] as const,
};

export function useExtensions() {
	return useQuery({ queryKey: extensionKeys.all, queryFn: () => apiFetch<ExtensionInfo[]>("/extensions"), staleTime: 60_000 });
}

/** True when the user has turned this extension on and it has what it needs to run. */
export function useExtensionReady(id: ExtensionId): boolean {
	const { data } = useExtensions();
	const extension = data?.find((e) => e.id === id);
	return !!extension?.enabled && extension.ready;
}

/** The extensions that are on and ready: what the UI slots render, by ID. */
export function useReadyExtensions(): ReadonlySet<ExtensionId> {
	const { data } = useExtensions();
	return new Set((data ?? []).filter((e) => e.enabled && e.ready).map((e) => e.id));
}

export function useTrackingSettings(enabled = true) {
	return useQuery({ queryKey: extensionKeys.tracking, queryFn: () => apiFetch<TrackingSettings>("/extensions/tracking"), enabled });
}

export function useSaveTrackingSettings() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (update: TrackingSettingsUpdate) =>
			apiFetch<TrackingSettings>("/extensions/tracking", { method: "PUT", body: JSON.stringify(update) }),
		onSuccess: (saved) => {
			queryClient.setQueryData(extensionKeys.tracking, saved);
			queryClient.invalidateQueries({ queryKey: extensionKeys.all, exact: true });
		},
	});
}

export function useTemplates(enabled = true) {
	return useQuery({ queryKey: extensionKeys.templates, queryFn: () => apiFetch<TemplatesSettings>("/extensions/templates"), enabled });
}

export function useSaveTemplates() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (update: TemplatesSettingsUpdate) =>
			apiFetch<TemplatesSettings>("/extensions/templates", { method: "PUT", body: JSON.stringify(update) }),
		onSuccess: (saved) => {
			queryClient.setQueryData(extensionKeys.templates, saved);
			queryClient.invalidateQueries({ queryKey: extensionKeys.all, exact: true });
		},
	});
}

export function useFollowUps(enabled = true) {
	return useQuery({ queryKey: extensionKeys.followups, queryFn: () => apiFetch<FollowUpsSettings>("/extensions/followups"), enabled });
}

export function useSaveFollowUps() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (update: FollowUpsSettingsUpdate) =>
			apiFetch<FollowUpsSettings>("/extensions/followups", { method: "PUT", body: JSON.stringify(update) }),
		onSuccess: (saved) => {
			queryClient.setQueryData(extensionKeys.followups, saved);
			queryClient.invalidateQueries({ queryKey: ["extensions", "followups", "status"] });
			queryClient.invalidateQueries({ queryKey: extensionKeys.all, exact: true });
		},
	});
}

/** This mailbox's follow-ups, with whether each one has been answered. */
export function useFollowUpStatus(mailboxId: string) {
	return useQuery({
		queryKey: extensionKeys.followUpStatus(mailboxId),
		queryFn: () => apiFetch<FollowUpStatus[]>(`/extensions/followups/status?mailboxId=${encodeURIComponent(mailboxId)}`),
		// The list changes when mail arrives or a reminder is set from a composer.
		staleTime: 0,
		refetchOnMount: "always",
	});
}

export function useCancelFollowUp(mailboxId: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => apiFetch<FollowUpsSettings>(`/extensions/followups/${encodeURIComponent(id)}`, { method: "DELETE" }),
		onSuccess: (saved) => {
			queryClient.setQueryData(extensionKeys.followups, saved);
			queryClient.invalidateQueries({ queryKey: extensionKeys.followUpStatus(mailboxId) });
		},
	});
}

export function useSnoozeFollowUp(mailboxId: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: ({ id, dueAt }: { id: string; dueAt: number }) =>
			apiFetch<FollowUpsSettings>(`/extensions/followups/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ dueAt }) }),
		onSuccess: (saved) => {
			queryClient.setQueryData(extensionKeys.followups, saved);
			queryClient.invalidateQueries({ queryKey: extensionKeys.followUpStatus(mailboxId) });
		},
	});
}

export function useUnsubscribe(enabled = true) {
	return useQuery({ queryKey: extensionKeys.unsubscribe, queryFn: () => apiFetch<UnsubscribeSettings>("/extensions/unsubscribe"), enabled });
}

export function useSaveUnsubscribe() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (update: UnsubscribeSettingsUpdate) =>
			apiFetch<UnsubscribeSettings>("/extensions/unsubscribe", { method: "PUT", body: JSON.stringify(update) }),
		onSuccess: (saved) => {
			queryClient.setQueryData(extensionKeys.unsubscribe, saved);
			queryClient.invalidateQueries({ queryKey: extensionKeys.all, exact: true });
		},
	});
}

/** The unsubscribe choices in this conversation's newest received message. */
export function useUnsubscribeInfo(mailboxId: string, threadId: string, enabled = true) {
	return useQuery({
		queryKey: extensionKeys.unsubscribeInfo(mailboxId, threadId),
		queryFn: () => apiFetch<UnsubscribeInfo>(`/extensions/unsubscribe/info?mailboxId=${encodeURIComponent(mailboxId)}&threadId=${encodeURIComponent(threadId)}`),
		enabled,
		retry: false,
	});
}

export function useOneClickUnsubscribe(mailboxId: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (messageId: string) =>
			apiFetch<{ ok: true }>("/extensions/unsubscribe/one-click", { method: "POST", body: JSON.stringify({ mailboxId, messageId }) }),
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: extensionKeys.unsubscribe });
		},
	});
}

export function useCalendar(enabled = true) {
	return useQuery({ queryKey: extensionKeys.calendar, queryFn: () => apiFetch<CalendarSettings>("/extensions/calendar"), enabled });
}

export function useSaveCalendar() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (update: CalendarSettingsUpdate) =>
			apiFetch<CalendarSettings>("/extensions/calendar", { method: "PUT", body: JSON.stringify(update) }),
		onSuccess: (saved) => {
			queryClient.setQueryData(extensionKeys.calendar, saved);
			queryClient.invalidateQueries({ queryKey: extensionKeys.all, exact: true });
		},
	});
}

/** Imports an iCalendar file, merging events by UID. */
export function useImportCalendar() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: async (file: File) => {
			if (file.size > 900 * 1024) throw new Error("That file is too big. Import at most about 900 KB at a time.");
			return apiFetch<CalendarSettings>("/extensions/calendar/import.ics", { method: "POST", body: JSON.stringify({ ics: await file.text() }) });
		},
		onSuccess: (saved) => {
			queryClient.setQueryData(extensionKeys.calendar, saved);
			queryClient.invalidateQueries({ queryKey: extensionKeys.all, exact: true });
		},
	});
}

export function useAiSettings(enabled = true) {
	return useQuery({ queryKey: extensionKeys.ai, queryFn: () => apiFetch<AiSettings>("/extensions/ai"), enabled });
}

export function useSaveAiSettings() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (update: AiSettingsUpdate) => apiFetch<AiSettings>("/extensions/ai", { method: "PUT", body: JSON.stringify(update) }),
		onSuccess: (saved) => {
			queryClient.setQueryData(extensionKeys.ai, saved);
			queryClient.invalidateQueries({ queryKey: extensionKeys.all, exact: true });
			// The list belongs to the previous key/URL: drop it, and refetch if the dialog is open.
			queryClient.resetQueries({ queryKey: extensionKeys.aiModels });
		},
	});
}

export function useAiModels(enabled: boolean) {
	return useQuery({
		queryKey: extensionKeys.aiModels,
		queryFn: () => apiFetch<AiModelOption[]>("/extensions/ai/models"),
		enabled,
		retry: false,
		staleTime: 10 * 60_000,
	});
}

/** POSTs to an AI endpoint and streams the plain-text answer as it's written. */
export async function streamAiText(path: string, body: unknown, onText: (soFar: string) => void, signal?: AbortSignal): Promise<string> {
	const res = await fetch(apiUrl(path), {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
		signal,
		redirect: API_REDIRECT,
	});
	if (isSessionExpired(res)) throw new ApiRequestError(401, handleExpiredSession());
	if (!res.ok) {
		const err = (await res.json().catch(() => null)) as ApiError | null;
		throw new ApiRequestError(res.status, err?.error ?? res.statusText);
	}
	const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
	let text = "";
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			text += value;
			onText(text);
		}
	} catch (err) {
		if (signal?.aborted) throw err;
		throw new Error(text ? "The answer was cut off. Try again." : "The AI provider didn't answer. Try again.");
	}
	if (!text.trim()) throw new Error("The model returned an empty answer. Try again, or choose another model.");
	return text;
}

export type AiRunState = { status: "idle" } | { status: "running"; text: string } | { status: "done"; text: string } | { status: "error"; error: string; text: string };

/** One AI request at a time, cancellable, with its streamed text as state. */
export function useAiRun() {
	const [state, setState] = useState<AiRunState>({ status: "idle" });
	const controller = useRef<AbortController | null>(null);

	const cancel = useCallback(() => {
		controller.current?.abort();
		controller.current = null;
	}, []);
	useEffect(() => cancel, [cancel]);

	const run = useCallback(
		async (path: string, body: unknown) => {
			cancel();
			const c = new AbortController();
			controller.current = c;
			setState({ status: "running", text: "" });
			try {
				const text = await streamAiText(path, body, (t) => !c.signal.aborted && setState({ status: "running", text: t }), c.signal);
				if (!c.signal.aborted) setState({ status: "done", text: text.trim() });
				return text.trim();
			} catch (err) {
				if (c.signal.aborted) return null;
				setState((s) => ({ status: "error", error: (err as Error).message, text: "text" in s ? s.text : "" }));
				return null;
			}
		},
		[cancel],
	);

	const reset = useCallback(() => {
		cancel();
		setState({ status: "idle" });
	}, [cancel]);

	return { state, run, cancel: reset, reset };
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Model text (blank lines between paragraphs) as editor HTML. */
export function textToHtml(text: string): string {
	return text
		.trim()
		.split(/\n{2,}/)
		.map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
		.join("");
}
