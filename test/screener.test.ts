import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DraftDetail, Label, Mailbox, MessageDetail, ScreenerActionResult, ScreenerSender, ThreadDetail, ThreadPage } from "../shared/api";
import type { WebhookEvent } from "../shared/webhooks";
import { handleInbound } from "../workers/email/inbound";
import { transport } from "../workers/email/outbound";
import { getMailbox, type IngestInput } from "../workers/mailbox/MailboxDO";
import { eml, inbound, makeMailbox } from "./helpers";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();
const patchSettings = (api: string, body: object) => send(`${api}/settings`, body, "PATCH");

let outbox: EmailMessageBuilder[] = [];
const realSend = transport.send;

beforeEach(() => {
	outbox = [];
	transport.send = async (_env, message) => {
		outbox.push(message);
		return { messageId: `<screener-${outbox.length}@cfw.test>` };
	};
});

afterEach(() => {
	transport.send = realSend;
});

async function setup(screenerOn = false) {
	const mb = await makeMailbox();
	const api = `/api/mailboxes/${mb.id}`;
	if (screenerOn) expect((await patchSettings(api, { screener: true })).status).toBe(200);
	const deliver = async (opts: Omit<Parameters<typeof eml>[0], "to">) => {
		const { message, rejected } = inbound(eml({ to: mb.address, ...opts }), mb.address);
		await handleInbound(message, env);
		expect(rejected).toEqual([]);
	};
	const subjects = async (label: string) => (await get<ThreadPage>(`${api}/threads?label=${label}`)).threads.map((t) => t.subject).sort();
	const detail = async (subject: string, label = "SCREENER") => {
		const thread = (await get<ThreadPage>(`${api}/threads?label=${label}`)).threads.find((t) => t.subject === subject)!;
		return get<ThreadDetail>(`${api}/threads/${thread.id}`);
	};
	const search = async (q: string) => (await get<ThreadPage>(`${api}/threads?q=${encodeURIComponent(q)}`)).threads.map((t) => t.subject);
	const labels = () => get<Label[]>(`${api}/labels`);
	const screener = () => get<ScreenerSender[]>(`${api}/screener`);
	const decide = (sender: string, action: "allow" | "block") =>
		send(`${api}/screener/${encodeURIComponent(sender)}`, { action });
	return { mb, api, deliver, subjects, detail, search, labels, screener, decide };
}

/** A direct ingest input, for assertions the HTTP path can't see (such as `notify`). */
function ingestInput(mailbox: Mailbox, overrides: Partial<IngestInput> = {}): IngestInput {
	const now = Date.now();
	return {
		id: crypto.randomUUID(),
		messageId: `direct-${crypto.randomUUID()}@outside.test`,
		inReplyTo: null,
		references: [],
		from: { name: "Direct Sender", address: "direct@outside.test" },
		to: [{ name: "Me", address: mailbox.address }],
		cc: [],
		bcc: [],
		replyTo: [],
		subject: "Direct message",
		sentAt: now,
		receivedAt: now,
		text: "Hello",
		html: null,
		htmlKey: null,
		rawKey: null,
		size: 5,
		authResults: null,
		attachments: [],
		labelIds: ["INBOX", "UNREAD"],
		automated: false,
		...overrides,
	};
}

describe("first-contact screening", () => {
	it("leaves the Inbox alone when the Screener is off", async () => {
		const { deliver, subjects } = await setup();
		await deliver({ subject: "Normal mail", messageId: "off1@outside.test", from: "New <new@outside.test>" });

		expect(await subjects("INBOX")).toEqual(["Normal mail"]);
		expect(await subjects("SCREENER")).toEqual([]);
	});

	it("holds a new sender in the Screener instead of the Inbox, with no notification", async () => {
		const { mb, api, deliver, subjects } = await setup(true);
		await deliver({ subject: "First contact", messageId: "on1@outside.test", from: "Nadia <nadia@outside.test>" });

		expect(await subjects("INBOX")).toEqual([]);
		expect(await subjects("SCREENER")).toEqual(["First contact"]);
		expect(await subjects("ALL")).toEqual([]);

		const thread = (await get<ThreadPage>(`${api}/threads?label=SCREENER`)).threads[0]!;
		expect(thread.labelIds).toEqual(expect.arrayContaining(["SCREENER", "UNREAD"]));
		expect(thread.labelIds).not.toContain("INBOX");

		// `notify` is what the inbound pipeline turns into a push; it is absent while screened.
		const result = await getMailbox(env, mb.id).ingest(
			ingestInput(mb, { from: { name: "Another", address: "another@outside.test" }, subject: "Also screened" }),
		);
		expect(result.status).toBe("stored");
		expect("notify" in result ? result.notify : undefined).toBeUndefined();
	});

	it("does not let a sender-written automated header bypass the Screener", async () => {
		const { deliver, subjects } = await setup(true);
		await deliver({
			subject: "A newsletter",
			messageId: "auto1@outside.test",
			from: "Digest <digest@outside.test>",
			extraHeaders: ["Precedence: bulk", "List-Id: <digest.outside.test>"],
		});

		expect(await subjects("SCREENER")).toEqual(["A newsletter"]);
		expect(await subjects("INBOX")).toEqual([]);
	});

	it("keeps an existing conversation visible when a screened reply joins it", async () => {
		const { api, deliver, subjects, search, screener } = await setup();
		await deliver({ subject: "Project", messageId: "thread1@outside.test", from: "Known <known@outside.test>" });
		expect(await subjects("INBOX")).toEqual(["Project"]);
		expect((await patchSettings(api, { screener: true })).status).toBe(200);

		// A different, unknown sender replies inside the existing conversation.
		await deliver({
			subject: "Re: Project",
			messageId: "thread2@outside.test",
			inReplyTo: "thread1@outside.test",
			from: "Stranger <stranger@outside.test>",
		});
		expect((await screener()).map((sender) => sender.sender)).toContain("stranger@outside.test");
		expect(await subjects("INBOX")).toEqual(["Project"]);
		expect(await subjects("ALL")).toEqual(["Project"]);
		expect(await search("Project")).toContain("Project");
	});

	it("keeps an archived conversation visible when a screened reply is blocked", async () => {
		const { api, deliver, subjects, search, decide } = await setup();
		await deliver({ subject: "Archive", messageId: "arch1@outside.test", from: "Known <known@outside.test>" });
		const thread = (await get<ThreadPage>(`${api}/threads?label=ALL`)).threads[0]!;
		expect((await send(`${api}/threads/modify`, { threadIds: [thread.id], removeLabelIds: ["INBOX"] })).status).toBe(200);
		expect(await subjects("INBOX")).toEqual([]);

		expect((await patchSettings(api, { screener: true })).status).toBe(200);
		await deliver({
			subject: "Re: Archive",
			messageId: "arch2@outside.test",
			inReplyTo: "arch1@outside.test",
			from: "Stranger <stranger@outside.test>",
		});
		expect(await subjects("ALL")).toContain("Archive");
		expect(await search("Archive")).toContain("Archive");

		// Block moves only the quarantined message; the owner's conversation stays put.
		expect((await decide("stranger@outside.test", "block")).status).toBe(200);
		expect(await subjects("ALL")).toContain("Archive");
		expect(await subjects("SPAM")).not.toContain("Archive");
		expect(await search("Archive")).toContain("Archive");
	});

	it("treats a saved contact, someone you have written to, and an existing thread as known", async () => {
		const { api, deliver, subjects } = await setup(true);

		// A saved address book contact.
		expect((await send(`${api}/address-book`, { name: "Saved", emails: ["saved@outside.test"] })).status).toBe(201);
		await deliver({ subject: "From a contact", messageId: "known1@outside.test", from: "Saved <saved@outside.test>" });
		expect(await subjects("INBOX")).toContain("From a contact");

		// A recipient of a message this mailbox sent.
		expect((await patchSettings(api, { undoSendSeconds: 0 })).status).toBe(200);
		const draft = await (await send(`${api}/drafts`, { to: [{ name: "Friend", address: "friend@outside.test" }], subject: "Hello there", html: "<p>Hi</p>" })).json<DraftDetail>();
		expect((await send(`${api}/drafts/${draft.id}/send`, {})).status).toBe(200);
		await deliver({ subject: "A reply", messageId: "known2@outside.test", from: "Friend <friend@outside.test>" });
		expect(await subjects("INBOX")).toContain("A reply");

		// A conversation that already exists outside the Screener.
		expect((await patchSettings(api, { screener: false })).status).toBe(200);
		await deliver({ subject: "Before screening", messageId: "known3@outside.test", from: "Earlier <earlier@outside.test>" });
		expect((await patchSettings(api, { screener: true })).status).toBe(200);
		await deliver({ subject: "After screening", messageId: "known4@outside.test", from: "Earlier <earlier@outside.test>" });
		expect(await subjects("INBOX")).toContain("After screening");
		expect(await subjects("SCREENER")).not.toContain("After screening");
	});

	it("still runs filters on screened mail, so a filter that trashes it wins", async () => {
		const { api, deliver, subjects } = await setup(true);
		expect(
			(
				await send(`${api}/filters`, {
					query: "from:filtered@outside.test",
					actions: { archive: false, markRead: false, star: false, important: false, trash: true, labelId: null },
				})
			).status,
		).toBe(201);

		await deliver({ subject: "Filtered away", messageId: "filter1@outside.test", from: "Filtered <filtered@outside.test>" });
		expect(await subjects("SCREENER")).toEqual([]);
		expect(await subjects("TRASH")).toContain("Filtered away");
	});

	it("does not screen an authenticated local mailbox on this deployment", async () => {
		const { deliver, subjects } = await setup(true);
		const local = await makeMailbox();
		await deliver({
			subject: "Local mail",
			messageId: "local1@outside.test",
			from: `Local <${local.address}>`,
			extraHeaders: ["Authentication-Results: mx.cloudflare.net; dmarc=pass"],
		});

		expect(await subjects("INBOX")).toEqual(["Local mail"]);
		expect(await subjects("SCREENER")).toEqual([]);
	});

	it("screens a spoofed local address that the edge did not authenticate", async () => {
		const { deliver, subjects } = await setup(true);
		const local = await makeMailbox();
		await deliver({ subject: "Spoofed local", messageId: "local2@outside.test", from: `Local <${local.address}>` });

		expect(await subjects("INBOX")).toEqual([]);
		expect(await subjects("SCREENER")).toEqual(["Spoofed local"]);
	});
});

describe("the Screener", () => {
	it("groups waiting senders and their conversations", async () => {
		const { deliver, screener } = await setup(true);
		await deliver({ subject: "First", messageId: "group1@outside.test", from: "Nadia <nadia@outside.test>" });
		await deliver({ subject: "Second", messageId: "group2@outside.test", from: "Nadia <nadia@outside.test>" });
		await deliver({ subject: "Other", messageId: "group3@outside.test", from: "Owen <owen@outside.test>" });

		const list = await screener();
		// Newest first: Owen wrote most recently; Nadia has the older, larger backlog.
		expect(list.map((s) => [s.sender, s.count])).toEqual([
			["owen@outside.test", 1],
			["nadia@outside.test", 2],
		]);
		expect(list[0]).toMatchObject({ name: "Owen", latestSubject: "Other", hasAttachments: false });
		expect(list[1]).toMatchObject({ name: "Nadia", latestSubject: "Second" });
	});

	it("allows a sender: the backlog moves to the Inbox, the blocked entry goes, and future mail is welcome", async () => {
		const { api, deliver, subjects, screener, decide } = await setup(true);
		await deliver({ subject: "Screened hello", messageId: "allow1@outside.test", from: "New <new@outside.test>" });
		expect(await subjects("SCREENER")).toEqual(["Screened hello"]);

		// A blocked-sender entry may exist for the same address; allowing lifts it.
		expect((await send(`${api}/blocked-senders`, { value: "new@outside.test" })).status).toBe(201);

		const res = await decide("new@outside.test", "allow");
		expect(res.status).toBe(200);
		expect(await res.json<ScreenerActionResult>()).toEqual({ moved: 1 });

		expect(await subjects("INBOX")).toEqual(["Screened hello"]);
		expect(await subjects("SCREENER")).toEqual([]);
		expect(await screener()).toEqual([]);
		expect((await get<{ value: string }[]>(`${api}/blocked-senders`)).map((b) => b.value)).not.toContain("new@outside.test");

		await deliver({ subject: "Follow up", messageId: "allow2@outside.test", from: "New <new@outside.test>" });
		expect(await subjects("INBOX")).toContain("Follow up");
		expect(await subjects("SCREENER")).toEqual([]);
	});

	it("blocks a sender: the backlog moves to Spam and future mail is blocked", async () => {
		const { deliver, subjects, detail, decide } = await setup(true);
		await deliver({ subject: "Screened spam", messageId: "block1@outside.test", from: "Junk <junk@outside.test>" });

		const res = await decide("junk@outside.test", "block");
		expect(res.status).toBe(200);
		expect(await res.json<ScreenerActionResult>()).toEqual({ moved: 1 });
		expect(await subjects("SCREENER")).toEqual([]);
		expect(await subjects("SPAM")).toEqual(["Screened spam"]);
		const backlog = await detail("Screened spam", "SPAM");
		expect(backlog.messages[0]!.spamSignals).toMatchObject({ blocked: true });

		await deliver({ subject: "Again", messageId: "block2@outside.test", from: "Junk <junk@outside.test>" });
		expect(await subjects("SPAM")).toContain("Again");
		expect(await subjects("INBOX")).not.toContain("Again");
		const { messages } = await detail("Again", "SPAM");
		const latest = messages.at(-1) as MessageDetail;
		expect(latest.spamSignals).toMatchObject({ blocked: true });
	});

	it("keeps screened mail out of Inbox, All Mail, label counts and default search", async () => {
		const { api, deliver, subjects, labels, screener, search } = await setup(true);
		await deliver({ subject: "Screener secret", messageId: "count1@outside.test", from: "Hidden <hidden@outside.test>" });

		const all = await labels();
		expect(all.find((l) => l.id === "INBOX")?.total).toBe(0);
		const screenerLabel = all.find((l) => l.id === "SCREENER")!;
		expect(screenerLabel).toMatchObject({ name: "Screener", type: "system", total: 1, unread: 1 });
		expect((await subjects("INBOX"))).toEqual([]);
		expect((await subjects("ALL"))).toEqual([]);
		expect((await screener()).map((s) => s.sender)).toEqual(["hidden@outside.test"]);

		expect(await search("Screener secret")).toEqual([]);
		expect(await search("in:screener Screener secret")).toEqual(["Screener secret"]);

		const senderThreads = await get<ThreadPage>(`${api}/screener/${encodeURIComponent("hidden@outside.test")}`);
		expect(senderThreads.threads.map((t) => t.subject)).toEqual(["Screener secret"]);
	});

	it("does not move existing mail when switched on, and leaves screened mail when switched off", async () => {
		const { api, deliver, subjects } = await setup();
		await deliver({ subject: "Before", messageId: "toggle1@outside.test", from: "Before <before@outside.test>" });
		expect(await subjects("INBOX")).toEqual(["Before"]);

		expect((await patchSettings(api, { screener: true })).status).toBe(200);
		expect(await subjects("INBOX")).toEqual(["Before"]);
		expect(await subjects("SCREENER")).toEqual([]);

		await deliver({ subject: "During", messageId: "toggle2@outside.test", from: "During <during@outside.test>" });
		expect(await subjects("SCREENER")).toEqual(["During"]);

		expect((await patchSettings(api, { screener: false })).status).toBe(200);
		expect(await subjects("SCREENER")).toEqual(["During"]);
		await deliver({ subject: "After", messageId: "toggle3@outside.test", from: "After <after@outside.test>" });
		expect(await subjects("INBOX")).toEqual(["After", "Before"]);
	});

	it("reports screened mail to webhooks as folder screener, and says nothing about blocked senders", async () => {
		const { mb, api, deliver } = await setup(true);
		const events = async () => (await getMailbox(env, mb.id).eventsSince(0)).events.map((e) => JSON.parse(e.payload) as WebhookEvent);

		await deliver({ subject: "Screened event", messageId: "event1@outside.test", from: "Watcher <watcher@outside.test>" });
		const received = await events();
		expect(received).toHaveLength(1);
		expect(received[0]).toMatchObject({
			type: "message.received",
			data: { folder: "screener", subject: "Screened event" },
		});
		expect(received[0]!.data.labels).toContain("SCREENER");

		expect((await send(`${api}/blocked-senders`, { value: "blocked@outside.test" })).status).toBe(201);
		await deliver({ subject: "Blocked event", messageId: "event2@outside.test", from: "Blocked <blocked@outside.test>" });
		expect(await events()).toHaveLength(1);
	});
});
