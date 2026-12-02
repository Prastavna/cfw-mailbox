/**
 * A tiny ZIP writer (stored entries, no compression) for "Download all
 * attachments". Mail attachments are already compressed (images, PDFs,
 * office files), so deflating them would cost CPU for little gain.
 *
 * Format: PKWARE APPNOTE 4.3, single-disk, all entries stored.
 */

export interface ZipEntry {
	name: string;
	data: Uint8Array;
	/** Modification time; defaults to now. */
	date?: Date;
}

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[i] = c >>> 0;
	}
	return table;
})();

/** Continues a CRC-32 over more bytes; start one with 0xffffffff and finalise with `crc32`. */
export function crc32Update(crc: number, data: Uint8Array): number {
	let c = crc;
	for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
	return c >>> 0;
}

export function crc32(data: Uint8Array): number {
	return (crc32Update(0xffffffff, data) ^ 0xffffffff) >>> 0;
}

/** MS-DOS date and time, as ZIP stores them (local time, 2-second resolution). */
function dosDateTime(date: Date): { time: number; date: number } {
	const year = Math.max(1980, date.getFullYear());
	return {
		time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
		date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
	};
}

/** UTF-8 filename bytes (flag bit 11 tells extractors the encoding). */
const utf8 = (s: string) => new TextEncoder().encode(s);

/** Makes names unique: "a.txt", "a (2).txt", … */
export function uniqueNames(names: string[]): string[] {
	const used = new Set<string>();
	return names.map((name) => {
		let candidate = name;
		let n = 2;
		while (used.has(candidate.toLowerCase())) {
			const dot = name.lastIndexOf(".");
			candidate = dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
			n++;
		}
		used.add(candidate.toLowerCase());
		return candidate;
	});
}

export function createZip(entries: ZipEntry[]): Uint8Array {
	const now = new Date();
	const prepared = entries.map((e) => {
		const name = utf8(e.name);
		const { time, date } = dosDateTime(e.date ?? now);
		return { name, data: e.data, crc: crc32(e.data), time, date };
	});

	const localSize = prepared.reduce((n, e) => n + 30 + e.name.length + e.data.length, 0);
	const centralSize = prepared.reduce((n, e) => n + 46 + e.name.length, 0);
	const out = new Uint8Array(localSize + centralSize + 22);
	const view = new DataView(out.buffer);
	let offset = 0;

	const u16 = (v: number) => {
		view.setUint16(offset, v, true);
		offset += 2;
	};
	const u32 = (v: number) => {
		view.setUint32(offset, v >>> 0, true);
		offset += 4;
	};
	const bytes = (b: Uint8Array) => {
		out.set(b, offset);
		offset += b.length;
	};

	const localOffsets: number[] = [];
	for (const e of prepared) {
		localOffsets.push(offset);
		u32(0x04034b50); // local file header
		u16(20); // version needed
		u16(0x0800); // UTF-8 names
		u16(0); // stored
		u16(e.time);
		u16(e.date);
		u32(e.crc);
		u32(e.data.length);
		u32(e.data.length);
		u16(e.name.length);
		u16(0); // extra field length
		bytes(e.name);
		bytes(e.data);
	}

	const centralStart = offset;
	prepared.forEach((e, i) => {
		u32(0x02014b50); // central directory header
		u16(20); // version made by
		u16(20); // version needed
		u16(0x0800);
		u16(0);
		u16(e.time);
		u16(e.date);
		u32(e.crc);
		u32(e.data.length);
		u32(e.data.length);
		u16(e.name.length);
		u16(0); // extra
		u16(0); // comment
		u16(0); // disk number
		u16(0); // internal attributes
		u32(0); // external attributes
		u32(localOffsets[i]!);
		bytes(e.name);
	});

	const centralEnd = offset;
	u32(0x06054b50); // end of central directory
	u16(0);
	u16(0);
	u16(prepared.length);
	u16(prepared.length);
	u32(centralEnd - centralStart);
	u32(centralStart);
	u16(0);

	return out;
}
