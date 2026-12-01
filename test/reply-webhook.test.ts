import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleInbound } from "../workers/email/inbound";
import { parseMessage } from "../workers/email/parse";
import { notifyReplyWebhook, replyPayload, webhookTransport } from "../workers/email/reply-webhook";
import { TEXT_LIMIT } from "../workers/mailbox/keys";
import { eml, inbound, makeMailbox } from "./helpers";

const encode = (s: string) => new TextEncoder().encode(s);

describe("replyPayload", () => {
	it("builds the JSON the webhook receives", async () => {
		const parsed = await parseMessage(
			encode(
				eml({
					from: "Office <office@gov.test>",
					to: "Team <team@example.test>",
					subject: "Re: Order",
					messageId: "reply@gov.test",
					text: "The document is attached.",
					extraHeaders: ["Cc: Person <person@example.test>", "Auto-Submitted: auto-replied"],
				}),
			),
		);

		const payload = JSON.parse(replyPayload(parsed, "fallback", "AbC123")) as Record<string, unknown>;
		expect(payload.tag).toBe("AbC123");
		expect(payload.messageId).toBe("reply@gov.test");
		expect(payload.from).toEqual({ email: "office@gov.test", name: "Office" });
		expect(payload.to).toEqual(["team@example.test"]);
		expect(payload.cc).toEqual(["person@example.test"]);
		expect(payload.subject).toBe("Re: Order");
		expect(payload.text).toBe("The document is attached.");
		expect(payload.textTruncated).toBe(false);
		expect(payload.autoSubmitted).toBe("auto-replied");
		expect(payload.attachmentsOmitted).toBe(false);
	});

	it("bounds a sender's body at the storage limit", async () => {
		const big = "x".repeat(TEXT_LIMIT + 10_000);
		const parsed = await parseMessage(encode(eml({ to: "me@example.test", text: big })));
		const payload = JSON.parse(replyPayload(parsed, "id", "tag")) as { text: string; textTruncated: boolean };
		expect(payload.text).toHaveLength(TEXT_LIMIT);
		expect(payload.textTruncated).toBe(true);
	});

	it("uses the stored message id when the reply has none", async () => {
		const parsed = await parseMessage(encode(eml({ to: "me@example.test", text: "No id" })));
		const payload = JSON.parse(replyPayload(parsed, "stored-id", "tag")) as Record<string, unknown>;
		expect(payload.messageId).toBe("stored-id");
	});
});

describe("reply webhook delivery", () => {
	interface Sent {
		url: string;
		init: RequestInit;
	}
	let sent: Sent[] = [];
	const realSend = webhookTransport.send;

	beforeEach(() => {
		sent = [];
		webhookTransport.send = async (url, init) => {
			sent.push({ url, init });
			return new Response("{}", { status: 200 });
		};
	});
	afterEach(() => {
		webhookTransport.send = realSend;
	});

	it("posts a tagged message to the configured webhook", async () => {
		const mailbox = await makeMailbox();
		const [local, domain] = mailbox.address.split("@");
		const tagged = `${local}+tag-123@${domain}`;
		const { message, rejected } = inbound(
			eml({ to: tagged, subject: "Re: Order", messageId: "m1@sender.test", text: "Hello" }),
			tagged,
		);

		await handleInbound(message, env);

		expect(rejected).toEqual([]);
		expect(sent).toHaveLength(1);
		expect(sent[0]!.url).toBe(env.REPLY_WEBHOOK_URL);
		const headers = new Headers(sent[0]!.init.headers);
		expect(headers.get("authorization")).toBe(`Bearer ${env.REPLY_WEBHOOK_SECRET}`);
		const payload = JSON.parse(String(sent[0]!.init.body)) as Record<string, unknown>;
		expect(payload.tag).toBe("tag-123");
		expect(payload.messageId).toBe("m1@sender.test");
		expect(payload.to).toEqual([tagged]);
	});

	it("does nothing when no webhook is configured", async () => {
		const parsed = await parseMessage(encode(eml({ to: "me@example.test" })));
		await notifyReplyWebhook({} as Env, "tag", parsed, "id");
		expect(sent).toHaveLength(0);
	});
});
