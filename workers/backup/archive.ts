/**
 * A streaming ZIP writer for a few already-streaming objects (a backup's
 * manifest and mbox). Entries are stored with a data descriptor, so a large
 * mailbox is never buffered; the central directory is written at the end.
 */
import { crc32Update } from "../email/zip";

export interface ArchiveEntry {
	name: string;
	body: ReadableStream<Uint8Array>;
	date?: Date;
}

const encoder = new TextEncoder();

function dosDateTime(date: Date): { time: number; date: number } {
	const year = Math.max(1980, date.getFullYear());
	return {
		time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
		date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
	};
}

function localHeader(name: Uint8Array, time: number, date: number): Uint8Array {
	const out = new Uint8Array(30 + name.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, 0x04034b50, true);
	view.setUint16(4, 20, true);
	view.setUint16(6, 0x0808, true); // data descriptor + UTF-8 names
	view.setUint16(8, 0, true); // stored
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

export function zipStreams(entries: ArchiveEntry[]): ReadableStream<Uint8Array> {
	const central: CentralEntry[] = [];
	let offset = 0;

	async function* generate(): AsyncGenerator<Uint8Array> {
		for (const entry of entries) {
			const name = encoder.encode(entry.name);
			const { time, date } = dosDateTime(entry.date ?? new Date());
			const start = offset;
			const header = localHeader(name, time, date);
			offset += header.length;
			yield header;

			let crc = 0xffffffff;
			let size = 0;
			const reader = entry.body.getReader();
			try {
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					crc = crc32Update(crc, value);
					size += value.length;
					offset += value.length;
					yield value;
				}
			} finally {
				await reader.cancel();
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
