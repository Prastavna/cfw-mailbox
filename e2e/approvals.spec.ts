import type { APIRequestContext } from "@playwright/test";
import { expect, test, toast, type TestMailbox } from "./fixtures";

interface Held {
	token: string;
	tokenId: string;
	draftId: string;
	approvalId: string;
}

/** Creates a token, writes a draft, and has the token ask to send it. */
async function holdSend(request: APIRequestContext, mailbox: TestMailbox, subject: string): Promise<Held> {
	const me = await (await request.get("/api/me")).json();
	const tokenRes = await request.post("/api/tokens", {
		data: {
			name: `E2E approval ${crypto.randomUUID().slice(0, 6)}`,
			email: me.email,
			scopes: ["mail:read", "mail:draft", "mail:send"],
			mailboxIds: [mailbox.id],
		},
	});
	expect(tokenRes.status()).toBe(201);
	const created = await tokenRes.json();

	const draftRes = await request.post(`/api/mailboxes/${mailbox.id}/drafts`, {
		data: { to: [{ name: "Bob", address: "bob@example.test" }], subject, html: "<p>Held body for review.</p>" },
	});
	expect(draftRes.status()).toBe(201);
	const draft = await draftRes.json();

	const sendRes = await request.post(`/api/mailboxes/${mailbox.id}/drafts/${draft.id}/send`, {
		headers: { authorization: `Bearer ${created.token}` },
		data: {},
	});
	expect(sendRes.status()).toBe(202);
	const hold = await sendRes.json();
	expect(hold.status).toBe("pending_approval");
	return { token: created.token, tokenId: created.tokenInfo.id, draftId: draft.id, approvalId: hold.approvalId };
}

test("edits a held draft, then rejects it from Approvals", async ({ page, request, mailbox }) => {
	const held = await holdSend(request, mailbox, "Held for review");
	try {
		await page.goto(`/mail/${mailbox.id}/approvals`);
		await expect(page.getByRole("heading", { name: "Approvals", exact: true })).toBeVisible();
		const pending = page.getByRole("list", { name: "Pending sends" });
		await expect(pending.getByRole("button").filter({ hasText: "Held for review" })).toBeVisible();

		// Edit opens the underlying draft in the composer.
		await page.getByRole("button", { name: "Edit", exact: true }).click();
		const compose = page.getByRole("dialog").filter({ has: page.getByLabel("Subject") });
		await expect(compose).toBeVisible();
		await compose.getByLabel("Subject").fill("Edited held request");
		await expect
			.poll(async () => (await (await request.get(`/api/mailboxes/${mailbox.id}/drafts/${held.draftId}`)).json()).subject, { timeout: 15_000 })
			.toBe("Edited held request");
		await compose.getByRole("button", { name: "Save & close" }).click();
		await expect(compose).toBeHidden();

		await page.getByRole("button", { name: "Reject", exact: true }).click();
		const confirm = page.getByRole("dialog", { name: "Reject this send?" });
		await confirm.getByRole("button", { name: "Reject", exact: true }).click();
		await expect(toast(page, "Send rejected. The draft was discarded.")).toBeVisible();
		await expect(page.getByText("Nothing waiting")).toBeVisible();

		const approval = await (await request.get(`/api/mailboxes/${mailbox.id}/approvals/${held.approvalId}`)).json();
		expect(approval.status).toBe("rejected");
		expect((await request.get(`/api/mailboxes/${mailbox.id}/drafts/${held.draftId}`)).status()).toBe(404);
	} finally {
		await request.delete(`/api/tokens/${held.tokenId}`).catch(() => null);
	}
});

test("approves a held draft and it moves to Sent", async ({ page, request, mailbox }) => {
	const held = await holdSend(request, mailbox, "Approve this request");
	try {
		await page.goto(`/mail/${mailbox.id}/approvals`);
		await expect(page.getByRole("list", { name: "Pending sends" }).getByRole("button").filter({ hasText: "Approve this request" })).toBeVisible();

		await page.getByRole("button", { name: "Approve and send" }).click();
		await expect(toast(page, "Send approved and sent.")).toBeVisible();
		await expect(page.getByText("Nothing waiting")).toBeVisible();

		const sent = await (await request.get(`/api/mailboxes/${mailbox.id}/threads?label=SENT`)).json();
		expect(sent.threads.map((t: { subject: string }) => t.subject)).toContain("Approve this request");
		const approval = await (await request.get(`/api/mailboxes/${mailbox.id}/approvals/${held.approvalId}`)).json();
		expect(approval.status).toBe("sent");
	} finally {
		await request.delete(`/api/tokens/${held.tokenId}`).catch(() => null);
	}
});
