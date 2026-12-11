import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	DEFAULT_PUSH_PREFERENCES,
	normalizePushPreferences,
	parsePushPreferences,
	type PushSubscriptionState,
} from "../shared/api";
import { notifyApproval, notifyAssignment, notifyMention, notifyNewMail, notifySnoozed, pushTransport } from "../workers/push/notify";
import { toBase64Url } from "../workers/push/webpush";
import { getRegistry } from "../workers/registry/RegistryDO";
import { makeMailbox } from "./helpers";

const TEST_ADMIN = "admin@example.test";
const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method: string) =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function fakeBrowser() {
	const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
	const publicRaw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
	const auth = crypto.getRandomValues(new Uint8Array(16));
	return {
		endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`,
		keys: { p256dh: toBase64Url(publicRaw), auth: toBase64Url(auth) },
	};
}

let sent = 0;
const realSend = pushTransport.send;
beforeEach(() => {
	sent = 0;
	pushTransport.send = async () => {
		sent++;
		return new Response(null, { status: 201 });
	};
});
afterEach(() => {
	pushTransport.send = realSend;
});

describe("push preference serialization", () => {
	it("turns every event kind on for missing or damaged values", () => {
		expect(normalizePushPreferences(null)).toEqual(DEFAULT_PUSH_PREFERENCES);
		expect(normalizePushPreferences({ newMail: "no", snooze: false })).toEqual({ ...DEFAULT_PUSH_PREFERENCES, snooze: false });
		expect(parsePushPreferences("{not json")).toEqual(DEFAULT_PUSH_PREFERENCES);
		expect(parsePushPreferences(JSON.stringify({ approval: false }))).toEqual({ ...DEFAULT_PUSH_PREFERENCES, approval: false });
	});

	it("reads and writes preferences while older clients keep the saved choices", async () => {
		const mb = await makeMailbox();
		const browser = await fakeBrowser();
		const state = () =>
			call(`/api/push/subscription?endpoint=${encodeURIComponent(browser.endpoint)}`).then((res) => res.json<PushSubscriptionState>());

		expect((await state()).preferences).toEqual(DEFAULT_PUSH_PREFERENCES);

		const first = await send(
			"/api/push/subscription",
			{ subscription: browser, mailboxIds: [mb.id], preferences: { newMail: false, mention: false } },
			"PUT",
		);
		expect(first.status).toBe(200);
		expect(await first.json<PushSubscriptionState>()).toEqual({
			mailboxIds: [mb.id],
			preferences: { ...DEFAULT_PUSH_PREFERENCES, newMail: false, mention: false },
		});

		// An older client sends no preferences field; it must not reset the browser's choices.
		expect((await send("/api/push/subscription", { subscription: browser, mailboxIds: [mb.id] }, "PUT")).status).toBe(200);
		expect((await state()).preferences).toEqual({ ...DEFAULT_PUSH_PREFERENCES, newMail: false, mention: false });

		expect(
			(await send("/api/push/subscription", { subscription: browser, mailboxIds: [mb.id], preferences: { snooze: false } }, "PUT")).status,
		).toBe(200);
		expect((await state()).preferences).toEqual({ ...DEFAULT_PUSH_PREFERENCES, newMail: false, mention: false, snooze: false });
	});
});

describe("push preference filtering", () => {
	it("sends each event kind only to browsers that kept it on", async () => {
		const mb = await makeMailbox();
		const browser = await fakeBrowser();
		await getRegistry(env).savePushSubscription(TEST_ADMIN, { endpoint: browser.endpoint, ...browser.keys }, [mb.id], undefined, {
			newMail: false,
			snooze: true,
			assignment: false,
			mention: true,
			approval: false,
		});

		await notifyNewMail(env, mb, {
			threadId: "thread-mail",
			from: { name: "Alice", address: "alice@sender.test" },
			subject: "New",
			snippet: "Hello",
		});
		expect(sent).toBe(0);

		await notifySnoozed(env, mb, [{ id: "thread-snooze", subject: "Later" }]);
		expect(sent).toBe(1);

		await notifyAssignment(env, mb, { threadId: "thread-assign", subject: "Mine", by: TEST_ADMIN }, TEST_ADMIN);
		expect(sent).toBe(1);

		await notifyMention(env, mb, { threadId: "thread-note", subject: "Note", by: TEST_ADMIN, note: "Can you look?" }, [TEST_ADMIN]);
		expect(sent).toBe(2);

		await notifyApproval(env, mb, {
			id: "approval-1",
			threadId: null,
			subject: "Held",
			to: [{ name: "Bob", address: "bob@else.test" }],
		});
		expect(sent).toBe(2);
	});
});
