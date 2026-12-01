import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Mailbox, ThreadPage } from "../shared/api";
import type { UnsubscribeInfo, UnsubscribeSettings } from "../shared/extensions";
import { handleInbound } from "../workers/email/inbound";
import { api } from "../workers/api";
import { getRegistry } from "../workers/registry/RegistryDO";
import { isPublicHttpsUrl, parseUnsubscribeHeaders } from "../extensions/unsubscribe/headers";
import { eml, inbound, makeMailbox } from "./helpers";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const json = async <T>(path: string, init?: RequestInit) => (await call(path, init)).json<T>();
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function deliver(mailbox: Mailbox, opts: Omit<Parameters<typeof eml>[0], "to">) {
	const { message, rejected } = inbound(eml({ to: mailbox.address, ...opts }), mailbox.address);
	await handleInbound(message, env);
	expect(rejected).toEqual([]);
}

const LIST = ["List-Id: <news.example.test>"];
const ONE_CLICK = [
	...LIST,
	"List-Unsubscribe: <https://news.example.test/unsubscribe?id=1>, <mailto:unsub@example.test>",
	"List-Unsubscribe-Post: List-Unsubscribe=One-Click",
];

const news = { from: "News <news@example.test>" } as const;

let calls: { url: string; init?: RequestInit }[] = [];
const realFetch = globalThis.fetch;

beforeEach(async () => {
	calls = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		calls.push({ url: String(input), init });
		return new Response(null, { status: 204 });
	}) as typeof fetch;
	await send("/api/extensions/unsubscribe", { enabled: false }, "PUT");
});

afterEach(() => {
	globalThis.fetch = realFetch;
});

describe("List-Unsubscribe headers", () => {
	it("reads https, mailto, list id and one-click, across folded lines", () => {
		const raw = [
			"Subject: Hi",
			"List-Id: <weekly.example.test>",
			"List-Unsubscribe: <https://example.test/u?x=1>,",
			"\t<mailto:leave@example.test>",
			"List-Unsubscribe-Post: List-Unsubscribe=One-Click",
			"",
			"body",
		].join("\r\n");
		expect(parseUnsubscribeHeaders(raw)).toEqual({
			listId: "weekly.example.test",
			https: "https://example.test/u?x=1",
			mailto: "mailto:leave@example.test",
			oneClick: true,
		});
	});

	it("reports nothing for ordinary mail", () => {
		expect(parseUnsubscribeHeaders("Subject: Hi\r\n\r\nbody")).toEqual({ listId: null, https: null, mailto: null, oneClick: false });
	});

	it("only allows public https targets", () => {
		expect(isPublicHttpsUrl("https://news.example.test/u")).toBe(true);
		for (const bad of [
			"http://news.example.test/u",
			"https://localhost/u",
			"https://news.local/u",
			"https://127.0.0.1/u",
			"https://10.0.0.1/u",
			"https://intranet/u",
			"https://user:pass@news.example.test/u",
			"https://news.example.test:8080/u",
		]) {
			expect(isPublicHttpsUrl(bad), bad).toBe(false);
		}
	});
});

describe("the unsubscribe extension", () => {
	it("finds the newest received message's link", async () => {
		const mb = await makeMailbox();
		await deliver(mb, { ...news, subject: "Weekly", messageId: "w1@sender.test", text: "Hello", extraHeaders: ONE_CLICK });
		const page = await json<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=INBOX`);

		const info = await json<UnsubscribeInfo>(`/api/extensions/unsubscribe/info?mailboxId=${mb.id}&threadId=${page.threads[0]!.id}`);
		expect(info).toMatchObject({
			sender: { address: "news@example.test" },
			listId: "news.example.test",
			url: "https://news.example.test/unsubscribe?id=1",
			oneClick: true,
			mailto: "mailto:unsub@example.test",
		});
	});

	it("posts one click to the message's own link and remembers the sender", async () => {
		const mb = await makeMailbox();
		await deliver(mb, { ...news, subject: "Weekly", messageId: "w1@sender.test", text: "Hello", extraHeaders: ONE_CLICK });
		const page = await json<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=INBOX`);
		const info = await json<UnsubscribeInfo>(`/api/extensions/unsubscribe/info?mailboxId=${mb.id}&threadId=${page.threads[0]!.id}`);
		await send("/api/extensions/unsubscribe", { enabled: true }, "PUT");

		const res = await send("/api/extensions/unsubscribe/one-click", { mailboxId: mb.id, messageId: info.messageId });
		expect(res.status).toBe(200);
		expect(calls).toHaveLength(1);
		expect(calls[0]!.url).toBe("https://news.example.test/unsubscribe?id=1");
		expect(calls[0]!.init).toMatchObject({ method: "POST", body: "List-Unsubscribe=One-Click" });

		const settings = await json<UnsubscribeSettings>("/api/extensions/unsubscribe");
		expect(settings.history[0]).toMatchObject({ address: "news@example.test", name: "News" });
	});

	it("refuses one-click for a read-only viewer", async () => {
		const mb = await makeMailbox();
		const viewer = "viewer@example.test";
		expect((await getRegistry(env).setMember(mb.id, viewer, "viewer")).ok).toBe(true);
		await deliver(mb, { ...news, subject: "Weekly", messageId: "w1@sender.test", text: "Hello", extraHeaders: ONE_CLICK });
		const page = await json<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=INBOX`);
		const info = await json<UnsubscribeInfo>(`/api/extensions/unsubscribe/info?mailboxId=${mb.id}&threadId=${page.threads[0]!.id}`);

		const asViewer = (path: string, init?: RequestInit) =>
			api.fetch(new Request(`${BASE}${path}`, init), { ...env, DEV_USER_EMAIL: viewer });
		// A viewer may enable the extension for themselves, but not make the mailbox act.
		const enabled = await asViewer("/api/extensions/unsubscribe", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ enabled: true }),
		});
		expect(enabled.status).toBe(200);

		const res = await asViewer("/api/extensions/unsubscribe/one-click", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ mailboxId: mb.id, messageId: info.messageId }),
		});
		expect(res.status).toBe(403);
		expect(calls).toHaveLength(0);
	});

	it("refuses one-click when the sender didn't offer it", async () => {
		const mb = await makeMailbox();
		await deliver(mb, {
			...news,
			subject: "Weekly",
			messageId: "w1@sender.test",
			text: "Hello",
			extraHeaders: [...LIST, "List-Unsubscribe: <https://news.example.test/unsubscribe>"],
		});
		const page = await json<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=INBOX`);
		const info = await json<UnsubscribeInfo>(`/api/extensions/unsubscribe/info?mailboxId=${mb.id}&threadId=${page.threads[0]!.id}`);
		expect(info).toMatchObject({ url: "https://news.example.test/unsubscribe", oneClick: false });
		await send("/api/extensions/unsubscribe", { enabled: true }, "PUT");

		const res = await send("/api/extensions/unsubscribe/one-click", { mailboxId: mb.id, messageId: info.messageId });
		expect(res.status).toBe(400);
		expect(calls).toHaveLength(0);
	});

	it("does not expose unsafe targets, even if the message offers one-click", async () => {
		const mb = await makeMailbox();
		await deliver(mb, {
			...news,
			subject: "Weekly",
			messageId: "w1@sender.test",
			text: "Hello",
			extraHeaders: [...LIST, "List-Unsubscribe: <http://news.example.test/unsubscribe>", "List-Unsubscribe-Post: List-Unsubscribe=One-Click"],
		});
		const page = await json<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=INBOX`);
		const info = await json<UnsubscribeInfo>(`/api/extensions/unsubscribe/info?mailboxId=${mb.id}&threadId=${page.threads[0]!.id}`);
		expect(info).toMatchObject({ url: null, oneClick: false });
	});
});
