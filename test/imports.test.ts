import { env, exports } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { CreateImportResponse, ImportJob, Label, ThreadDetail, ThreadPage } from "../shared/api";
import { api } from "../workers/api";
import { handleInbound } from "../workers/email/inbound";
import { emailEntryName, inflateZipEntry, listZipEntries, mapImportLabels, ZipEntryTooLargeError } from "../workers/email/import";
import { fromLine, prepareMboxMessage } from "../workers/email/mbox";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { getRegistry } from "../workers/registry/RegistryDO";
import { eml, inbound, makeMailbox, PNG } from "./helpers";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();
const encode = (value: string) => new TextEncoder().encode(value);

async function deliver(mb: { address: string }, opts: Omit<Parameters<typeof eml>[0], "to">) {
	const { message } = inbound(eml({ to: mb.address, ...opts }), mb.address);
	await handleInbound(message, env);
}

/** Creates a job and uploads the bytes in 8 MiB parts, without completing it yet. */
async function uploadImport(
	mb: { id: string },
	kind: "mbox" | "eml" | "zip",
	filename: string,
	bytes: Uint8Array,
): Promise<{ importId: string; parts: { partNumber: number; etag: string }[] }> {
	const res = await send(`/api/mailboxes/${mb.id}/imports`, { kind, filename, size: bytes.byteLength });
	expect(res.status, await res.clone().text()).toBe(201);
	const created = await res.json<CreateImportResponse>();
	const parts: { partNumber: number; etag: string }[] = [];
	for (let offset = 0, partNumber = 1; offset < bytes.byteLength; offset += created.partSize, partNumber++) {
		const chunk = bytes.subarray(offset, offset + created.partSize);
		const put = await call(`/api/mailboxes/${mb.id}/imports/${created.importId}/parts/${partNumber}`, {
			method: "PUT",
			body: chunk.slice().buffer as ArrayBuffer,
		});
		expect(put.status, await put.clone().text()).toBe(200);
		parts.push({ partNumber, etag: (await put.json<{ etag: string }>()).etag });
	}
	return { importId: created.importId, parts };
}

/** Creates a job, uploads the bytes in 8 MiB parts and completes it. */
async function startImport(mb: { id: string }, kind: "mbox" | "eml" | "zip", filename: string, bytes: Uint8Array): Promise<ImportJob> {
	const { importId, parts } = await uploadImport(mb, kind, filename, bytes);
	const done = await send(`/api/mailboxes/${mb.id}/imports/${importId}/complete`, { parts });
	expect(done.status, await done.clone().text()).toBe(200);
	return done.json<ImportJob>();
}

async function job(mb: { id: string }, id: string): Promise<ImportJob> {
	return get<ImportJob>(`/api/mailboxes/${mb.id}/imports/${id}`);
}

/** Runs the mailbox alarm until the job stops changing. */
async function runImport(mb: { id: string }, id: string): Promise<ImportJob> {
	const stub = getMailbox(env, mb.id);
	let current = await job(mb, id);
	for (let i = 0; i < 30 && (current.status === "queued" || current.status === "running"); i++) {
		await runDurableObjectAlarm(stub);
		current = await job(mb, id);
	}
	return current;
}

function mbox(messages: string[]): Uint8Array {
	const body = messages
		.map((raw) => `${fromLine("alice@sender.test", Date.now())}${raw.endsWith("\n") ? raw : `${raw}\n`}`)
		.join("");
	return encode(body);
}

describe("importing mail", () => {
	it("round-trips an exported mailbox: subjects, threads, attachments, no duplicates on a re-run", async () => {
		const source = await makeMailbox();
		await deliver(source, { subject: "Plans", messageId: "plan-1@x.test", text: "first" });
		await deliver(source, { subject: "Re: Plans", messageId: "plan-2@x.test", inReplyTo: "plan-1@x.test", text: "second" });
		await deliver(source, {
			subject: "Solo with a file",
			messageId: "solo-1@x.test",
			text: "see attached",
			attachments: [{ filename: "photo.png", mimeType: "image/png", content: PNG }],
		});

		const exported = new Uint8Array(await (await call(`/api/mailboxes/${source.id}/export.mbox`)).arrayBuffer());
		const target = await makeMailbox();
		const started = await startImport(target, "mbox", "everything.mbox", exported);
		const finished = await runImport(target, started.id);
		expect(finished).toMatchObject({ status: "done", imported: 3, skipped: 0, failed: 0 });

		const threads = (await get<ThreadPage>(`/api/mailboxes/${target.id}/threads?label=ALL`)).threads;
		expect(threads.map((t) => t.subject).sort()).toEqual(["Plans", "Solo with a file"]);
		expect(threads.find((t) => t.subject === "Plans")?.messageCount).toBe(2);
		const solo = threads.find((t) => t.subject === "Solo with a file")!;
		const detail = await get<ThreadDetail>(`/api/mailboxes/${target.id}/threads/${solo.id}`);
		expect(detail.messages).toHaveLength(1);
		expect(detail.messages[0]!.attachments.map((a) => a.filename)).toEqual(["photo.png"]);
		expect(detail.messages[0]!.messageId).toBe("solo-1@x.test");

		// Importing the same file again adds nothing, even though it is a new job.
		const again = await runImport(target, (await startImport(target, "mbox", "again.mbox", exported)).id);
		expect(again).toMatchObject({ status: "done", imported: 0, skipped: 3, failed: 0 });
		expect((await get<ThreadPage>(`/api/mailboxes/${target.id}/threads?label=ALL`)).threads).toHaveLength(2);
	});

	it("imports a single .eml and a zip of .eml files, skipping non-mail entries", async () => {
		const one = await makeMailbox();
		const single = await runImport(one, (await startImport(one, "eml", "one.eml", encode(eml({ to: one.address, subject: "Just one", messageId: "one@x.test" })))).id);
		expect(single).toMatchObject({ status: "done", imported: 1, skipped: 0 });
		expect((await get<ThreadPage>(`/api/mailboxes/${one.id}/threads?label=INBOX`)).threads[0]?.subject).toBe("Just one");

		const two = await makeMailbox();
		const zip = zipSync({
			"inbox/first.eml": encode(eml({ to: two.address, subject: "Zip one", messageId: "zip-1@x.test" })),
			"inbox/second.eml": encode(eml({ to: two.address, subject: "Zip two", messageId: "zip-2@x.test" })),
			"inbox/notes.txt": encode("not mail"),
			"inbox/": new Uint8Array(),
		});
		const zipped = await runImport(two, (await startImport(two, "zip", "mail.zip", zip)).id);
		expect(zipped).toMatchObject({ status: "done", imported: 2, skipped: 2, failed: 0 });
		expect((await get<ThreadPage>(`/api/mailboxes/${two.id}/threads?label=INBOX`)).threads.map((t) => t.subject).sort()).toEqual([
			"Zip one",
			"Zip two",
		]);
	});

	it("keeps going when a zip entry is corrupt", async () => {
		const mb = await makeMailbox();
		const zip = zipSync({
			"good.eml": encode(eml({ to: mb.address, subject: "Good", messageId: "good@x.test" })),
			"broken.eml": encode(eml({ to: mb.address, subject: "Broken", messageId: "broken@x.test" })),
			"also-good.eml": encode(eml({ to: mb.address, subject: "Also good", messageId: "also-good@x.test" })),
		});
		// Corrupt the deflate stream of the middle entry, leaving the archive's index intact.
		const broken = listZipEntries(zip).find((entry) => entry.name === "broken.eml")!;
		zip.fill(0xff, broken.compressedOffset, broken.compressedOffset + Math.min(32, broken.compressedSize));

		const finished = await runImport(mb, (await startImport(mb, "zip", "some.zip", zip)).id);
		expect(finished).toMatchObject({ status: "done", imported: 2, failed: 1 });
		expect((await get<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=INBOX`)).threads.map((t) => t.subject).sort()).toEqual([
			"Also good",
			"Good",
		]);
	});

	it("maps Gmail labels, read/starred state and keeps the original date", async () => {
		const mb = await makeMailbox();
		const date = "Mon, 01 Jun 2015 10:00:00 +0000";
		await runImport(
			mb,
			(
				await startImport(
					mb,
					"eml",
					"inbox.eml",
					encode(
						eml({
							to: mb.address,
							subject: "From the archive",
							messageId: "labels-1@x.test",
							date,
							text: "hello",
							extraHeaders: ["X-Gmail-Labels: Inbox,Work,Opened,Starred"],
						}),
					),
				)
			).id,
		);
		await runImport(
			mb,
			(
				await startImport(
					mb,
					"eml",
					"sent-gmail.eml",
					encode(
						eml({
							to: mb.address,
							subject: "Really sent",
							messageId: "labels-3@x.test",
							date,
							text: "sent",
							extraHeaders: ["X-Gmail-Labels: Sent"],
						}),
					),
				)
			).id,
		);
		await runImport(
			mb,
			(
				await startImport(
					mb,
					"eml",
					"trash.eml",
					encode(
						eml({
							to: mb.address,
							subject: "Old trash",
							messageId: "labels-4@x.test",
							date,
							text: "trash",
							extraHeaders: ["X-Gmail-Labels: Trash"],
						}),
					),
				)
			).id,
		);

		const labels = await get<Label[]>(`/api/mailboxes/${mb.id}/labels`);
		expect(labels.find((l) => l.name === "Work")?.total).toBe(1);
		expect(labels.find((l) => l.id === "SENT")?.total).toBe(1);
		expect(labels.find((l) => l.id === "TRASH")?.total).toBe(1);
		expect((await get<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=INBOX`)).threads.map((t) => t.subject)).toEqual([
			"From the archive",
		]);

		const [thread] = (await get<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=INBOX`)).threads;
		const detail = await get<ThreadDetail>(`/api/mailboxes/${mb.id}/threads/${thread!.id}`);
		expect(detail.messages[0]!.sentAt).toBe(Date.parse(date));
		expect(detail.thread.unread).toBe(false);
		expect(detail.thread.labelIds).toEqual(expect.arrayContaining(["STARRED", labels.find((l) => l.name === "Work")!.id]));

		// Threading is by Message-ID only: a "Re:" subject with no References starts a new conversation.
		await runImport(
			mb,
			(
				await startImport(
					mb,
					"eml",
					"re.eml",
					encode(
						eml({
							to: mb.address,
							subject: "Re: From the archive",
							messageId: "labels-5@x.test",
							date,
							text: "not a reply",
							extraHeaders: ["X-Gmail-Labels: Inbox"],
						}),
					),
				)
			).id,
		);
		expect((await get<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=INBOX`)).threads).toHaveLength(2);
	});

	it("never runs filters, the Screener, notifications or webhooks", async () => {
		const mb = await makeMailbox();
		await send(`/api/mailboxes/${mb.id}/settings`, { screener: true }, "PATCH");
		expect((await send(`/api/mailboxes/${mb.id}/filters`, { query: "from:alice@sender.test", actions: { trash: true } })).status).toBe(201);

		await runImport(
			mb,
			(
				await startImport(
					mb,
					"eml",
					"quiet.eml",
					encode(eml({ to: mb.address, subject: "Quiet arrival", messageId: "quiet@x.test", text: "no fuss" })),
				)
			).id,
		);

		// It stayed in the Inbox: neither the filter nor the Screener touched it.
		expect((await get<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=INBOX`)).threads.map((t) => t.subject)).toEqual(["Quiet arrival"]);
		expect(await get<unknown[]>(`/api/mailboxes/${mb.id}/screener`)).toEqual([]);
		expect((await get<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=TRASH`)).threads).toEqual([]);
		// Imported mail is never announced: the webhook outbox is empty.
		const events = await runInDurableObject(getMailbox(env, mb.id), (_instance, state) =>
			state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM outbox_events").one(),
		);
		expect(events.n).toBe(0);
	});

	it("pauses, resumes, cancels, and resumes the cursor across alarm runs", async () => {
		const mb = await makeMailbox();
		const messages = Array.from({ length: 25 }, (_, i) =>
			eml({ to: mb.address, subject: `Bulk ${i + 1}`, messageId: `bulk-${i + 1}@x.test`, text: `message ${i + 1}` }),
		);
		// Upload without completing the job, so no alarm runs behind the test's back.
		const { importId, parts } = await uploadImport(mb, "mbox", "bulk.mbox", mbox(messages));
		const stub = getMailbox(env, mb.id);

		// One batch is bounded at about 20 messages; the cursor records where to carry on.
		const snapshot = await runInDurableObject(stub, async (instance, state) => {
			const upload = await (instance as unknown as {
				getImportUpload(id: string): Promise<{ r2Key: string; uploadId: string } | null>;
			}).getImportUpload(importId);
			await env.BUCKET.resumeMultipartUpload(upload!.r2Key, upload!.uploadId).complete(parts);
			state.storage.sql.exec("UPDATE imports SET status = 'queued' WHERE id = ?", importId);
			await (instance as unknown as { processImportBatch(): Promise<void> }).processImportBatch();
			const running = state.storage.sql
				.exec<{ status: string; imported: number; cursor: string | null }>(
					"SELECT status, imported, cursor FROM imports WHERE id = ?",
					importId,
				)
				.one();
			await (instance as unknown as { pauseImport(id: string): Promise<unknown> }).pauseImport(importId);
			const paused = state.storage.sql
				.exec<{ status: string; imported: number }>("SELECT status, imported FROM imports WHERE id = ?", importId)
				.one();
			return { running, paused };
		});
		expect(snapshot.running.status).toBe("running");
		expect(snapshot.running.imported).toBe(20);
		expect(Number(snapshot.running.cursor)).toBeGreaterThan(0);

		// Paused jobs don't run, and no alarm is left to wake them.
		let current = await job(mb, importId);
		expect(current.status).toBe("paused");
		expect(await runDurableObjectAlarm(stub)).toBe(false);
		expect((await job(mb, importId)).imported).toBe(20);

		current = await (await send(`/api/mailboxes/${mb.id}/imports/${importId}/resume`, {})).json<ImportJob>();
		expect(current.status).toBe("queued");
		const finished = await runImport(mb, importId);
		expect(finished).toMatchObject({ status: "done", imported: 25, skipped: 0, failed: 0 });
		expect((await get<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=INBOX`)).threads).toHaveLength(25);

		// Cancelling a half-finished upload leaves the row as a record and removes the upload.
		const cancelled = await uploadImport(mb, "eml", "cancel.eml", encode(eml({ to: mb.address, subject: "Never", messageId: "cancel@x.test" })));
		const res = await send(`/api/mailboxes/${mb.id}/imports/${cancelled.importId}/cancel`, {});
		expect(res.status).toBe(200);
		expect((await res.json<ImportJob>()).status).toBe("cancelled");
		expect((await env.BUCKET.list({ prefix: `imports/${mb.id}/${cancelled.importId}/` })).objects).toHaveLength(0);
		expect(await runDurableObjectAlarm(stub)).toBe(false);
		expect((await get<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=INBOX`)).threads.some((t) => t.subject === "Never")).toBe(false);
	});

	it("skips a message over 25 MiB and counts it", async () => {
		const mb = await makeMailbox();
		const huge = encode(`From: alice@sender.test\r\nTo: ${mb.address}\r\nSubject: Huge\r\nMessage-ID: <huge@x.test>\r\n\r\n`);
		const bytes = new Uint8Array(huge.length + 25 * 1024 * 1024 + 1024);
		bytes.set(huge.subarray(0, huge.length));
		bytes.fill(0x78, huge.length);
		const finished = await runImport(mb, (await startImport(mb, "eml", "huge.eml", bytes)).id);
		expect(finished).toMatchObject({ status: "done", imported: 0, skipped: 1, failed: 0 });
		expect((await get<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=ALL`)).threads).toEqual([]);
	});

	it("validates sizes, kinds, file names, parts and access", async () => {
		const mb = await makeMailbox();
		const base = `/api/mailboxes/${mb.id}/imports`;
		expect((await send(base, { kind: "mbox", filename: "x.mbox", size: 2 * 1024 ** 3 + 1 })).status).toBe(413);
		expect((await send(base, { kind: "pst", filename: "x.pst", size: 10 })).status).toBe(400);
		expect((await send(base, { kind: "mbox", filename: "../x.mbox", size: 10 })).status).toBe(400);
		expect((await send(base, { kind: "zip", filename: "x.zip", size: 101 * 1024 * 1024 })).status).toBe(413);
		expect((await send(base, { kind: "eml", filename: "x.eml", size: 0 })).status).toBe(400);

		const created = await (await send(base, { kind: "eml", filename: "x.eml", size: 10 })).json<CreateImportResponse>();
		for (const part of ["0", "10001", "abc"]) {
			expect((await call(`${base}/${created.importId}/parts/${part}`, { method: "PUT", body: encode("x") })).status).toBe(400);
		}
		expect(
			(await call(`${base}/${created.importId}/parts/1`, { method: "PUT", body: new Uint8Array(10 * 1024 * 1024 + 1) })).status,
		).toBe(413);
		expect((await send(`${base}/${created.importId}/complete`, { parts: [] })).status).toBe(400);

		// Another mailbox can't see or drive it.
		const other = await makeMailbox();
		expect((await call(`/api/mailboxes/${other.id}/imports/${created.importId}`)).status).toBe(404);
		expect((await send(`/api/mailboxes/${other.id}/imports/${created.importId}/pause`, {})).status).toBe(404);
		expect((await call(`/api/mailboxes/${other.id}/imports`)).status).toBe(200);

		// A viewer can watch progress but not start anything.
		const viewer = "import-viewer@example.test";
		expect((await getRegistry(env).setMember(mb.id, viewer, "viewer")).ok).toBe(true);
		const asViewer = (path: string, init?: RequestInit) => api.fetch(new Request(`${BASE}${path}`, init), { ...env, DEV_USER_EMAIL: viewer });
		expect((await asViewer(base)).status).toBe(200);
		expect(
			(
				await asViewer(base, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ kind: "eml", filename: "v.eml", size: 5 }),
				})
			).status,
		).toBe(403);
		expect((await asViewer(`${base}/${created.importId}/cancel`, { method: "POST" })).status).toBe(403);
	});
});

describe("import size measurement", () => {
	it("records the assembled object's size, not the client's declared size", async () => {
		const mb = await makeMailbox();
		const bytes = encode(eml({ to: mb.address, subject: "Measured", messageId: "measured@x.test" }));
		const base = `/api/mailboxes/${mb.id}/imports`;
		// The create request claims a single byte; the server must use the real object.
		const created = await (await send(base, { kind: "eml", filename: "small.eml", size: 1 })).json<CreateImportResponse>();
		const put = await call(`${base}/${created.importId}/parts/1`, { method: "PUT", body: bytes.slice().buffer as ArrayBuffer });
		expect(put.status).toBe(200);
		const done = await send(`${base}/${created.importId}/complete`, {
			parts: [{ partNumber: 1, etag: (await put.json<{ etag: string }>()).etag }],
		});
		expect(done.status).toBe(200);
		expect((await done.json<ImportJob>()).size).toBe(bytes.byteLength);
	});
});

describe("import helpers", () => {
	it("undoes mboxrd quoting and drops the separator line", () => {
		const message = encode("From alice@sender.test Mon Jan  1 00:00:00 2024\nFrom: a@b.test\n\n>From here\n>>From there\n");
		const prepared = new TextDecoder().decode(prepareMboxMessage(message));
		expect(prepared.startsWith("From: a@b.test")).toBe(true);
		expect(prepared).toContain("\nFrom here\n>From there\n");
	});

	it("rejects unsafe zip entry names", () => {
		expect(emailEntryName("../evil.eml")).toBeNull();
		expect(emailEntryName("/etc/evil.eml")).toBeNull();
		expect(emailEntryName("C:\\evil.eml")).toBeNull();
		expect(emailEntryName("folder/")).toBeNull();
		expect(emailEntryName("folder/readme.txt")).toBeNull();
		expect(emailEntryName("folder/ok.eml")).toBe("ok.eml");
	});

	it("bounds inflation by the real stream rather than the declared size", () => {
		const zip = zipSync({ "big.eml": new Uint8Array(5 * 1024 * 1024) });
		const entry = listZipEntries(zip)[0]!;
		// The central directory is attacker-controlled: claim a tiny entry.
		expect(() => inflateZipEntry(zip, { ...entry, uncompressedSize: 1024 }, 1024)).toThrow(ZipEntryTooLargeError);

		const small = zipSync({ "ok.eml": encode("hello") });
		expect(new TextDecoder().decode(inflateZipEntry(small, listZipEntries(small)[0]!, 1024))).toBe("hello");
	});

	it("maps Gmail labels and defaults a bare message to the Inbox", () => {
		expect(mapImportLabels(null, null)).toMatchObject({ system: ["INBOX"], read: false });
		expect(mapImportLabels("Inbox,Work,Opened,Starred", null)).toMatchObject({
			system: expect.arrayContaining(["INBOX", "STARRED"]),
			users: ["Work"],
			read: true,
			starred: true,
		});
		expect(mapImportLabels("Sent", null).system).toEqual(["SENT"]);
		expect(mapImportLabels('Trash,"Travel Plans"', null)).toMatchObject({ system: ["TRASH"], users: ["Travel Plans"] });
		expect(mapImportLabels("Category Updates", null).users).toEqual(["Updates"]);
		expect(mapImportLabels(null, "RO").read).toBe(true);
	});
});
