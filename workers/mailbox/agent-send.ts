import type { EmailAddress, SendResult } from "../../shared/api";
import { normalizeAddress } from "../../shared/address";
import type { Principal } from "../auth/principal";
import { isAgent } from "../auth/principal";
import { HttpError } from "../lib/http";
import { ok, type Result } from "../lib/result";
import type { MailboxDO } from "./MailboxDO";

/**
 * One send path for the browser, the REST API and MCP.
 *
 * A person's send goes out as before. A token's send is held when the mailbox
 * asks for approval and the recipients aren't allowlisted, or refused in
 * `draft_only` mode. Keeping the check here means every caller applies the
 * same rule.
 */

export interface ApprovalHold {
	status: "pending_approval";
	approvalId: string;
	mailboxId: string;
}

export type SendOutcome = SendResult | ApprovalHold;

/** Allowlist entries are an address (`person@example.com`) or a whole domain (`@example.com`). */
export function recipientAllowed(address: string, allowed: readonly string[]): boolean {
	const value = normalizeAddress(address);
	return allowed.some((entry) => {
		const candidate = entry.trim().toLowerCase();
		if (!candidate) return false;
		if (candidate.startsWith("@")) return value.endsWith(candidate);
		return value === candidate;
	});
}

export function everyRecipientAllowed(recipients: EmailAddress[], allowed: readonly string[]): boolean {
	return recipients.every((recipient) => recipientAllowed(recipient.address, allowed));
}

export async function sendDraftAs(input: {
	env: Env;
	principal: Principal;
	mailboxId: string;
	stub: DurableObjectStub<MailboxDO>;
	draftId: string;
	at?: number;
	trackingOrigin?: string | null;
}): Promise<Result<SendOutcome>> {
	const { principal, stub, draftId, at, trackingOrigin } = input;
	if (!isAgent(principal)) {
		return stub.sendDraft(draftId, { at, trackingOrigin, queuedBy: principal.email });
	}

	const draft = await stub.getDraft(draftId);
	// A missing draft (or an already-sent one) gets the normal 404/409 from sendDraft.
	if (!draft) return stub.sendDraft(draftId, { at, trackingOrigin, queuedBy: principal.email });

	const settings = await stub.getSettings();
	if (settings.agentSend === "draft_only") {
		throw new HttpError(403, "This mailbox only accepts drafts from API tokens");
	}
	const recipients = [...draft.to, ...draft.cc, ...draft.bcc];
	if (settings.agentSend === "approve" && !everyRecipientAllowed(recipients, settings.allowedRecipients)) {
		const approval = await stub.requestApproval({
			draftId,
			requestedBy: principal.tokenId,
			requestedByToken: principal.label,
		});
		if (!approval.ok) return approval;
		return ok({ status: "pending_approval", approvalId: approval.value.id, mailboxId: input.mailboxId });
	}

	return stub.sendDraft(draftId, { at, trackingOrigin, queuedBy: principal.email });
}
