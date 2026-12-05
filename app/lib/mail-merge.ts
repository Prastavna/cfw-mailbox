import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreateMailMergeRequest, MailMerge, MailMergeSummary } from "../../shared/api";
import { apiFetch, queryKeys } from "./api";

export const mailMergeKeys = {
	all: (mailboxId: string) => [...queryKeys.mailbox(mailboxId), "mail-merges"] as const,
	detail: (mailboxId: string, id: string) => [...queryKeys.mailbox(mailboxId), "mail-merges", id] as const,
};

/** Recent merges for the Scheduled banner; poll while one is running. */
export function useMailMerges(mailboxId: string) {
	return useQuery({
		queryKey: mailMergeKeys.all(mailboxId),
		queryFn: () => apiFetch<MailMergeSummary[]>(`/mailboxes/${mailboxId}/mail-merges`),
		refetchInterval: (query) => ((query.state.data ?? []).some((m) => m.status === "running") ? 10_000 : false),
	});
}

export function useMailMergeActions(mailboxId: string) {
	const queryClient = useQueryClient();
	const start = useMutation({
		mutationFn: (request: CreateMailMergeRequest) =>
			apiFetch<MailMerge>(`/mailboxes/${mailboxId}/mail-merges`, { method: "POST", body: JSON.stringify(request) }),
		onSuccess: () => queryClient.invalidateQueries({ queryKey: mailMergeKeys.all(mailboxId) }),
	});
	const cancel = useMutation({
		mutationFn: (id: string) => apiFetch<MailMerge>(`/mailboxes/${mailboxId}/mail-merges/${id}/cancel`, { method: "POST", body: "{}" }),
		onSuccess: () => queryClient.invalidateQueries({ queryKey: mailMergeKeys.all(mailboxId) }),
	});
	return { start, cancel };
}
