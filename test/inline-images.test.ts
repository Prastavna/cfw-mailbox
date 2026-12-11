import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AttachmentInfo, DraftDetail } from "../shared/api";
import { transport } from "../workers/email/outbound";
import { makeMailbox, PNG } from "./helpers";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

let outbox: EmailMessageBuilder[] = [];
const realSend = transport.send;
beforeEach(() => {
	outbox = [];
	transport.send = async (_env, message) => {
		outbox.push(message);
		return { messageId: `<inline-${outbox.length}@cfw.test>` };
	};
});
afterEach(() => {
	transport.send = realSend;
});

describe("inline images", () => {
	it("uploads an inline part and sends it as multipart/related", async () => {
		const mb = await makeMailbox();
		const api = `/api/mailboxes/${mb.id}`;
		await send(`${api}/settings`, { undoSendSeconds: 0 }, "PATCH");
		const created = await send(`${api}/drafts`, {
			to: [{ name: "Bob", address: "bob@else.test" }],
			subject: "Logo",
			html: "<p>Hello</p>",
		});
		const draft = await created.json<DraftDetail>();
		const uploaded = await call(`${api}/drafts/${draft.id}/attachments?filename=logo.png&inline=1`, {
			method: "POST",
			headers: { "content-type": "image/png" },
			body: PNG,
		});
		expect(uploaded.status).toBe(201);
		const attachment = await uploaded.json<AttachmentInfo>();
		expect(attachment).toMatchObject({ disposition: "inline", mimeType: "image/png", filename: "logo.png" });
		expect(attachment.contentId).toBeTruthy();

		expect((await send(`${api}/drafts/${draft.id}/send`, {})).status).toBe(200);
		expect(outbox).toHaveLength(1);
		expect(outbox[0]!.attachments).toEqual([
			expect.objectContaining({ disposition: "inline", contentId: attachment.contentId, filename: "logo.png" }),
		]);

		const raw = await call(`${api}/messages/${draft.id}/raw`);
		expect(raw.status).toBe(200);
		const source = await raw.text();
		expect(source).toContain("multipart/related");
		expect(source).toContain(`Content-ID: <${attachment.contentId}>`);
	});
});
