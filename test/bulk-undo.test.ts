import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { MessageLabelChange, ModifyResult, ThreadPage } from "../shared/api";
import { handleInbound } from "../workers/email/inbound";
import { eml, inbound, makeMailbox } from "./helpers";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();

async function deliver(mb: { address: string }, subject: string) {
	const { message } = inbound(eml({ to: mb.address, subject, text: subject }), mb.address);
	await handleInbound(message, env);
}

describe("folder-wide actions", () => {
	it("returns changes that can undo a folder-wide label change", async () => {
		const mb = await makeMailbox();
		await deliver(mb, "One");
		await deliver(mb, "Two");
		const api = `/api/mailboxes/${mb.id}`;
		const before = await get<ThreadPage>(`${api}/threads?label=INBOX`);
		expect(before.threads).toHaveLength(2);

		const modified = await send(`${api}/threads/modify`, { labelId: "INBOX", addLabelIds: ["STARRED"], removeLabelIds: [] });
		expect(modified.status).toBe(200);
		const result = await modified.json<ModifyResult>();
		expect(result.changes.length).toBeGreaterThan(0);
		expect((await get<ThreadPage>(`${api}/threads?label=STARRED`)).threads).toHaveLength(2);

		const reverse: MessageLabelChange[] = result.changes.map((change) => ({
			messageId: change.messageId,
			addLabelIds: change.removeLabelIds,
			removeLabelIds: change.addLabelIds,
		}));
		expect((await send(`${api}/messages/modify`, { changes: reverse })).status).toBe(200);
		expect((await get<ThreadPage>(`${api}/threads?label=STARRED`)).threads).toHaveLength(0);
	});
});
