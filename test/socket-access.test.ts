import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Mailbox } from "../shared/api";
import {
	getMailbox,
	SOCKET_MAILBOX_HEADER,
	SOCKET_TOKEN_HEADER,
	SOCKET_USER_HEADER,
} from "../workers/mailbox/MailboxDO";
import { getRegistry } from "../workers/registry/RegistryDO";
import { makeMailbox } from "./helpers";

/** Opens the same upgrade the Worker forwards, and waits for the client end. */
async function openSocket(mailbox: Mailbox, email: string, tokenId?: string) {
	const headers = new Headers({
		Upgrade: "websocket",
		[SOCKET_USER_HEADER]: email,
		[SOCKET_MAILBOX_HEADER]: mailbox.id,
	});
	if (tokenId) headers.set(SOCKET_TOKEN_HEADER, tokenId);
	const response = await getMailbox(env, mailbox.id).fetch(new Request("http://mailbox/events", { headers }));
	expect(response.status).toBe(101);
	const socket = response.webSocket!;
	socket.accept();
	const closed = new Promise<number>((resolve) => socket.addEventListener("close", (event) => resolve(event.code)));
	// Pretend the last check was long ago, so the next alarm re-checks this socket.
	await runInDurableObject(getMailbox(env, mailbox.id), (instance) => {
		const server = (instance as unknown as { ctx: DurableObjectState }).ctx.getWebSockets()[0]!;
		const info = server.deserializeAttachment() as Record<string, unknown>;
		server.serializeAttachment({ ...info, checkedAt: 0 });
	});
	return { closed };
}

describe("live socket access", () => {
	it("closes an idle socket on the alarm after its member is removed", async () => {
		const mailbox = await makeMailbox();
		const email = `gone-${crypto.randomUUID().slice(0, 8)}@example.test`;
		await getRegistry(env).setMember(mailbox.id, email, "member");
		const { closed } = await openSocket(mailbox, email);

		await getRegistry(env).removeMember(mailbox.id, email);
		await runDurableObjectAlarm(getMailbox(env, mailbox.id));
		expect(await closed).toBe(4403);
	});

	it("closes a token's sockets when the token is revoked", async () => {
		const mailbox = await makeMailbox();
		const tokenId = crypto.randomUUID();
		await getRegistry(env).createApiToken({
			id: tokenId,
			name: "Socket token",
			email: env.DEV_USER_EMAIL,
			scopes: ["mail:read"],
			mailboxIds: [mailbox.id],
			secretHash: "hash",
			createdBy: env.DEV_USER_EMAIL,
			expiresAt: null,
		});
		const { closed } = await openSocket(mailbox, env.DEV_USER_EMAIL, tokenId);
		await getRegistry(env).revokeApiToken(tokenId);
		await getMailbox(env, mailbox.id).revokeTokenSockets(tokenId);
		expect(await closed).toBe(4403);
	});
});
