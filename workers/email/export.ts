import type { ExportItem } from "../mailbox/MailboxDO";
import { buildMime } from "./mime";
import { fromLine, mboxrdEscaper } from "./mbox";
import { crc32Update } from "./zip";

interface ExportSource {
	exportPage(cursor: number, limit?: number): Promise<{ items: ExportItem[]; nextCursor: number | null }> | { items: ExportItem[]; nextCursor: number | null };
}

const encoder = new TextEncoder();

/** The message's bytes: the raw copy from R2, or a rebuilt one for mail sent from here. */
export async function exportMessageBytes(bucket: R2Bucket, item: ExportItem): Promise<ReadableStream<Uint8Array>> {
	if (item.rawKey) {
		const object = await bucket.get(item.rawKey);
		if (object) return object.body;
	}
	const { htmlKey, attachments, ...source } = item.source;
	const html = source.html ?? (htmlKey ? ((await (await bucket.get(htmlKey))?.text()) ?? null) : null);
	const loaded = await Promise.all(
		attachments.map(async ({ r2Key, ...a }) => {
			const object = await bucket.get(r2Key);
			return object ? { ...a, content: new Uint8Array(await object.arrayBuffer()) } : null;
		}),
	);
	const bytes = buildMime({ ...source, html, attachments: loaded.filter((a) => a !== null) });
	return new Blob([bytes]).stream();
}

/**
 * Streams the whole mailbox as an mboxrd file, one message at a time, so memory use stays flat.
 * Each message gets an `X-Mailbox-Labels` header (like Gmail's `X-Gmail-Labels`).
 */
export function exportMbox(bucket: R2Bucket, mailbox: ExportSource): ReadableStream<Uint8Array> {
	let cursor: number | null = 0;
	let queue: ExportItem[] = [];
	let current: ReadableStreamDefaultReader<Uint8Array> | null = null;

	return new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				for (;;) {
					if (current) {
						const { done, value } = await current.read();
						if (!done) {
							controller.enqueue(value);
							return;
						}
						current = null;
					}
					if (!queue.length) {
						if (cursor === null) {
							controller.close();
							return;
						}
						const page = await mailbox.exportPage(cursor);
						queue = page.items;
						cursor = page.nextCursor;
						continue;
					}
					const item = queue.shift()!;
					const header =
						fromLine(item.source.from.address, item.receivedAt) +
						(item.labels.length ? `X-Mailbox-Labels: ${item.labels.join(",").replace(/[\r\n]/g, " ")}\r\n` : "") +
						`X-Mailbox-Received-At: ${item.receivedAt}\r\n`;
					const body = (await exportMessageBytes(bucket, item)).pipeThrough(mboxrdEscaper());
					controller.enqueue(encoder.encode(header));
					current = body.getReader();
				}
			},
			async cancel() {
				await current?.cancel();
			},
		},
		{ highWaterMark: 0 },
	);
}

/** A safe file name for one message inside a `.eml.zip`. */
export function exportFilename(item: ExportItem): string {
	const subject =
		item.source.subject
			.replace(/[\u0000-\u001f/\\:*?"<>|]+/g, " ")
			.replace(/\s+/g, " ")
			.trim()
			.slice(0, 80) || "message";
	return `${new Date(item.receivedAt).toISOString().slice(0, 10)} ${subject}.eml`;
}

/** Keeps a name unique inside one ZIP, case-insensitively ("a.eml", "a (2).eml", …). */
function uniqueName(used: Set<string>, name: string): string {
	let candidate = name;
	for (let n = 2; used.has(candidate.toLowerCase()); n++) {
		const dot = name.lastIndexOf(".");
		candidate = dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
	}
	used.add(candidate.toLowerCase());
	return candidate;
}

/** MS-DOS date and time, as ZIP stores them (local time, 2-second resolution). */
function dosDateTime(date: Date): { time: number; date: number } {
	const year = Math.max(1980, date.getFullYear());
	return {
		time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
		date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
	};
}

/** A local file header with no sizes: they follow the bytes in a data descriptor (flag bit 3). */
function localHeader(name: Uint8Array, time: number, date: number): Uint8Array {
	const out = new Uint8Array(30 + name.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, 0x04034b50, true);
	view.setUint16(4, 20, true);
	view.setUint16(6, 0x0808, true); // data descriptor + UTF-8 names
	view.setUint16(8, 0, true); // stored, not deflated
	view.setUint16(10, time, true);
	view.setUint16(12, date, true);
	view.setUint16(26, name.length, true);
	out.set(name, 30);
	return out;
}

function dataDescriptor(crc: number, size: number): Uint8Array {
	const out = new Uint8Array(16);
	const view = new DataView(out.buffer);
	view.setUint32(0, 0x08074b50, true);
	view.setUint32(4, crc, true);
	view.setUint32(8, size, true);
	view.setUint32(12, size, true);
	return out;
}

interface CentralEntry {
	name: Uint8Array;
	crc: number;
	size: number;
	offset: number;
	time: number;
	date: number;
}

function centralHeader(entry: CentralEntry): Uint8Array {
	const out = new Uint8Array(46 + entry.name.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, 0x02014b50, true);
	view.setUint16(4, 20, true);
	view.setUint16(6, 20, true);
	view.setUint16(8, 0x0808, true);
	view.setUint16(10, 0, true);
	view.setUint16(12, entry.time, true);
	view.setUint16(14, entry.date, true);
	view.setUint32(16, entry.crc, true);
	view.setUint32(20, entry.size, true);
	view.setUint32(24, entry.size, true);
	view.setUint16(28, entry.name.length, true);
	view.setUint32(42, entry.offset, true);
	out.set(entry.name, 46);
	return out;
}

function endOfCentralDirectory(count: number, size: number, offset: number): Uint8Array {
	const out = new Uint8Array(22);
	const view = new DataView(out.buffer);
	view.setUint32(0, 0x06054b50, true);
	view.setUint16(8, count, true);
	view.setUint16(10, count, true);
	view.setUint32(12, size, true);
	view.setUint32(16, offset, true);
	return out;
}

/**
 * Streams the chosen messages as a ZIP of `.eml` files, one at a time. Entries carry a data
 * descriptor (sizes and CRC follow the bytes), so a large selection never has to be buffered
 * to build the archive.
 */
export function exportEmlZip(bucket: R2Bucket, mailbox: ExportSource): ReadableStream<Uint8Array> {
	let cursor: number | null = 0;
	let queue: ExportItem[] = [];
	const central: CentralEntry[] = [];
	const used = new Set<string>();
	let offset = 0;
	let current: ReadableStreamDefaultReader<Uint8Array> | null = null;

	async function* generate(): AsyncGenerator<Uint8Array> {
		for (;;) {
			if (!queue.length) {
				if (cursor === null) break;
				const page = await mailbox.exportPage(cursor);
				queue = page.items;
				cursor = page.nextCursor;
				continue;
			}
			const item = queue.shift()!;
			const name = encoder.encode(uniqueName(used, exportFilename(item)));
			const { time, date } = dosDateTime(new Date(item.receivedAt));
			const start = offset;
			const header = localHeader(name, time, date);
			offset += header.length;
			yield header;

			let crc = 0xffffffff;
			let size = 0;
			current = (await exportMessageBytes(bucket, item)).getReader();
			try {
				for (;;) {
					const { done, value } = await current.read();
					if (done) break;
					crc = crc32Update(crc, value);
					size += value.length;
					offset += value.length;
					yield value;
				}
			} finally {
				await current.cancel();
				current = null;
			}
			const checksum = (crc ^ 0xffffffff) >>> 0;
			const descriptor = dataDescriptor(checksum, size);
			offset += descriptor.length;
			yield descriptor;
			central.push({ name, crc: checksum, size, offset: start, time, date });
		}
		const start = offset;
		for (const entry of central) {
			const bytes = centralHeader(entry);
			offset += bytes.length;
			yield bytes;
		}
		yield endOfCentralDirectory(central.length, offset - start, start);
	}

	const iterator = generate();
	return new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				const { done, value } = await iterator.next();
				if (done) controller.close();
				else controller.enqueue(value);
			},
			async cancel() {
				await iterator.return(undefined);
			},
		},
		{ highWaterMark: 0 },
	);
}
