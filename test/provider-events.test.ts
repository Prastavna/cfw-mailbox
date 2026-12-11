import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DraftDetail, MessageDelivery } from "../shared/api";
import { transport } from "../workers/email/outbound";
import { handleEmailEventBatch, parseEmailServiceEvent } from "../workers/email/events";
import { getRegistry } from "../workers/registry/RegistryDO";
import { makeMailbox } from "./helpers";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();

let providerId = "";
const realSend = transport.send;

beforeEach(() => {
	providerId = `<provider-${crypto.randomUUID()}@cfw.test>`;
	transport.send = async () => ({ messageId: providerId });
});
afterEach(() => {
	transport.send = realSend;
});

interface FakeMessage {
	id: string;
	body: unknown;
	attempts?: number;
}

function batch(messages: FakeMessage[], acks: string[], retries: string[]) {
	return {
		queue: "cfw-mailbox-email-events",
		messages: messages.map((message) => ({
			id: message.id,
			body: message.body,
			attempts: message.attempts ?? 1,
			timestamp: new Date(),
			ack: () => acks.push(message.id),
			retry: () => retries.push(message.id),
		})),
		ackAll: () => {},
		retryAll: () => {},
	} as unknown as MessageBatch<unknown>;
}

async function runEvents(messages: FakeMessage[]) {
	const acks: string[] = [];
	const retries: string[] = [];
	await handleEmailEventBatch(batch(messages, acks, retries), env);
	return { acks, retries };
}

async function sentMessage() {
	const mb = await makeMailbox();
	const api = `/api/mailboxes/${mb.id}`;
	await send(`${api}/settings`, { undoSendSeconds: 0 }, "PATCH");
	const created = await send(`${api}/drafts`, {
		to: [{ name: "Bob", address: "bob@else.test" }],
		subject: "Provider events",
		html: "<p>Hello</p>",
	});
	expect(created.status).toBe(201);
	const draft = await created.json<DraftDetail>();
	expect((await send(`${api}/drafts/${draft.id}/send`, {})).status).toBe(200);
	return { mb, api, draft };
}

describe("Email Service delivery events", () => {
	it("maps the event types and records them in the ledger", async () => {
		const { mb, api, draft } = await sentMessage();
		const mapping = await getRegistry(env).lookupProviderMessage(providerId.replace(/^<|>$/g, ""));
		expect(mapping).toEqual({ mailboxId: mb.id, messageId: draft.id });

		const delivered = {
			id: "evt-delivered",
			body: {
				type: "cf.email.sending.message.delivered",
				payload: { messageId: providerId, recipient: "bob@else.test", delivery: { status: "delivered", smtpStatusCode: "250" } },
				metadata: { eventId: "evt-delivered", eventTimestamp: new Date().toISOString() },
			},
		};
		expect(await runEvents([delivered])).toMatchObject({ acks: ["evt-delivered"], retries: [] });
		let state = await get<MessageDelivery>(`${api}/messages/${draft.id}/delivery`);
		expect(state.status).toBe("delivered");
		expect(state.events.map((e) => e.type)).toContain("delivered");

		// A redelivered event with the same provider id is a no-op.
		await runEvents([delivered]);
		state = await get<MessageDelivery>(`${api}/messages/${draft.id}/delivery`);
		expect(state.events.filter((e) => e.type === "delivered")).toHaveLength(1);

		await runEvents([
			{
				id: "evt-bounced",
				body: {
					type: "cf.email.sending.message.bounced",
					payload: {
						messageId: providerId,
						recipient: "bob@else.test",
						bounce: { type: "hard", message: "550 no such user", classification: "permanent" },
					},
					metadata: { eventId: "evt-bounced", eventTimestamp: new Date().toISOString() },
				},
			},
		]);
		state = await get<MessageDelivery>(`${api}/messages/${draft.id}/delivery`);
		expect(state.status).toBe("bounced");
		expect(state.events.find((e) => e.type === "bounced")).toMatchObject({
			source: "provider",
			recipient: "bob@else.test",
			errorDetail: "550 no such user",
		});
	});

	it("retries an event whose mapping is not written yet, then acks an unknown one after six tries", async () => {
		const unknown = (attempts: number): FakeMessage => ({
			id: `unknown-${attempts}`,
			attempts,
			body: {
				type: "cf.email.sending.message.delivered",
				payload: { messageId: "<not-yet-written@cfw.test>", recipient: "bob@else.test" },
				metadata: { eventId: `unknown-${attempts}` },
			},
		});
		expect(await runEvents([unknown(1)])).toMatchObject({ acks: [], retries: ["unknown-1"] });
		expect(await runEvents([unknown(6)])).toMatchObject({ acks: ["unknown-6"], retries: [] });
	});

	it("parses soft and hard bounces separately", () => {
		expect(parseEmailServiceEvent({ type: "cf.email.sending.message.bounced", payload: { messageId: "x@y", bounce: { type: "soft" } } })?.type).toBe("soft_bounced");
		expect(parseEmailServiceEvent({ type: "cf.email.sending.message.bounced", payload: { messageId: "x@y", bounce: { type: "hard" } } })?.type).toBe("bounced");
		expect(parseEmailServiceEvent({ type: "cf.email.sending.message.delivered", payload: {} })).toBeNull();
		expect(parseEmailServiceEvent({ type: "some.other.event", payload: { messageId: "x@y" } })).toBeNull();
	});
});
