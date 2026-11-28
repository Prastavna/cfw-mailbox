import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { AttachmentInfo, ThreadDetail, ThreadPage } from "../shared/api";
import { handleInbound } from "../workers/email/inbound";
import { eml, inbound, makeMailbox, PNG } from "./helpers";

const BASE = "http://localhost";
const call = (path: string) => exports.default.fetch(new Request(`${BASE}${path}`));
const get = async <T>(path: string) => (await call(path)).json<T>();
const encode = (s: string) => new TextEncoder().encode(s);

async function setup() {
	const mb = await makeMailbox();
	const { message } = inbound(
		eml({
			to: mb.address,
			subject: "Files",
			messageId: "files@x.test",
			text: "see attached",
			attachments: [
				{ filename: "photo.png", mimeType: "image/png", content: PNG },
				{ filename: "report.pdf", mimeType: "application/pdf", content: encode("%PDF-1.4 report") },
				{ filename: "notes.txt", mimeType: "text/plain", content: encode("hello notes") },
				{ filename: "page.html", mimeType: "text/html", content: encode("<script>alert(1)</script>") },
			],
		}),
		mb.address,
	);
	await handleInbound(message, env);
	const [thread] = (await get<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=INBOX`)).threads;
	const detail = await get<ThreadDetail>(`/api/mailboxes/${mb.id}/threads/${thread!.id}`);
	const byName = new Map(detail.messages[0]!.attachments.map((a) => [a.filename, a]));
	return { mb, messageId: detail.messages[0]!.id, byName };
}

const file = (byName: Map<string, AttachmentInfo>, name: string) => {
	const a = byName.get(name);
	if (!a) throw new Error(`missing ${name}`);
	return a;
};

describe("attachment preview", () => {
	it("serves images, PDFs and text inline, with a safe content type", async () => {
		const { mb, messageId, byName } = await setup();
		const path = (name: string, attachment: AttachmentInfo, query: string) =>
			`/api/mailboxes/${mb.id}/messages/${messageId}/attachments/${attachment.id}${query}`;

		const image = await call(path("photo.png", file(byName, "photo.png"), "?preview=1"));
		expect(image.status).toBe(200);
		expect(image.headers.get("content-type")).toBe("image/png");
		expect(image.headers.get("content-disposition")).toMatch(/^inline/);

		const pdf = await call(path("report.pdf", file(byName, "report.pdf"), "?preview=1"));
		expect(pdf.headers.get("content-type")).toBe("application/pdf");

		const text = await call(path("notes.txt", file(byName, "notes.txt"), "?preview=1"));
		expect(text.headers.get("content-type")).toBe("text/plain; charset=utf-8");
		expect(await text.text()).toBe("hello notes");

		// HTML is never rendered inline: it would run on our origin.
		const html = await call(path("page.html", file(byName, "page.html"), "?preview=1"));
		expect(html.headers.get("content-type")).toBe("application/octet-stream");
		expect(html.headers.get("content-disposition")).toMatch(/^attachment/);
	});

	it("downloads every attachment as one ZIP", async () => {
		const { mb, messageId, byName } = await setup();
		const res = await call(`/api/mailboxes/${mb.id}/messages/${messageId}/attachments.zip`);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/zip");
		expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="attachments\.zip"/);
		const zip = new Uint8Array(await res.arrayBuffer());
		const text = new TextDecoder().decode(zip);
		expect(text.startsWith("PK\u0003\u0004")).toBe(true);
		for (const name of byName.keys()) expect(text).toContain(name);
		expect(byName.size).toBe(4);
	});

	it("is a 404 for a message without attachments", async () => {
		const mb = await makeMailbox();
		const { message } = inbound(eml({ to: mb.address, subject: "None", messageId: "none@x.test", text: "hi" }), mb.address);
		await handleInbound(message, env);
		const [thread] = (await get<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=INBOX`)).threads;
		const detail = await get<ThreadDetail>(`/api/mailboxes/${mb.id}/threads/${thread!.id}`);
		expect((await call(`/api/mailboxes/${mb.id}/messages/${detail.messages[0]!.id}/attachments.zip`)).status).toBe(404);
	});
});
