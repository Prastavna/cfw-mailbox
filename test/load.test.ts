import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { ThreadDetail, ThreadPage, ThreadSummary } from "../shared/api";
import { handleInbound } from "../workers/email/inbound";
import { eml, inbound, makeMailbox } from "./helpers";

/**
 * A coarse budget for a large mailbox: the first page of the newest mail, a
 * search, and opening a conversation all stay well below a second of CPU each.
 *
 * The fixture fills the mailbox through the real inbound path, so it is slower
 * than the other unit tests. `LOAD_TEST=1` runs it; the normal suite leaves it
 * out. `pnpm exec vitest run test/load.test.ts` with that flag runs it alone.
 */

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const COUNT = 500;
// A test-only binding from vitest.config.ts, so the normal suite skips this file.
const loadTest = (env as Env & { LOAD_TEST?: string }).LOAD_TEST === "1";

describe.skipIf(!loadTest)("large mailbox load", () => {
	it(`lists, searches and opens a thread in a ${COUNT} message mailbox`, async () => {
		const mailbox = await makeMailbox();
		const api = `/api/mailboxes/${mailbox.id}`;
		const started = performance.now();
		for (let i = 1; i <= COUNT; i++) {
			const { message, rejected } = inbound(
				eml({
					to: mailbox.address,
					subject: `Load message ${i}`,
					messageId: `load-${i}@x.test`,
					text: `Message ${i} has the token needle-${i} in its body.`,
				}),
				mailbox.address,
			);
			await handleInbound(message, env);
			expect(rejected, `message ${i}`).toEqual([]);
		}
		const deliveredAt = performance.now();

		// The newest page is first, with no scan of older mail.
		const listStarted = performance.now();
		const page = await (await call(`${api}/threads?label=INBOX&limit=50`)).json<ThreadPage>();
		const listMs = performance.now() - listStarted;
		expect(page.threads).toHaveLength(50);
		expect(page.threads[0]?.subject).toBe(`Load message ${COUNT}`);
		expect(page.threads.at(-1)?.subject).toBe(`Load message ${COUNT - 49}`);
		expect(listMs, "newest page").toBeLessThan(1_000);

		const searchStarted = performance.now();
		const found = await (await call(`${api}/threads?q=${encodeURIComponent("needle-499")}`)).json<ThreadPage>();
		const searchMs = performance.now() - searchStarted;
		expect(found.threads.map((t: ThreadSummary) => t.subject)).toEqual(["Load message 499"]);
		expect(searchMs, "search").toBeLessThan(2_000);

		const threadId = found.threads[0]!.id;
		const threadStarted = performance.now();
		const detail = await (await call(`${api}/threads/${threadId}`)).json<ThreadDetail>();
		const threadMs = performance.now() - threadStarted;
		expect(detail.messages).toHaveLength(1);
		expect(detail.messages[0]?.text).toContain("needle-499");
		expect(threadMs, "open thread").toBeLessThan(1_000);

		// Tracks the fixture cost, so a change that makes it unusable is visible in the report.
		const totalMs = performance.now() - started;
		console.log(
			`load: ${COUNT} messages delivered in ${Math.round(deliveredAt - started)} ms; list ${Math.round(listMs)} ms, search ${Math.round(searchMs)} ms, thread ${Math.round(threadMs)} ms; total ${Math.round(totalMs)} ms`,
		);
	});
});
