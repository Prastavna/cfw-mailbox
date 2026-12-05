import { inflateSync } from "fflate";
import { SystemLabel } from "../mailbox/schema";
import { prepareMboxMessage } from "./mbox";

/**
 * Reading old mail from an uploaded file. Nothing here touches a mailbox: the
 * caller supplies a byte reader and stores whatever messages come out, so the
 * same code runs for tests and for the Durable Object's alarm.
 */

export interface ImportReader {
	size: number;
	/** Reads up to `length` bytes at `offset`; may return fewer at the end of the object. */
	read(offset: number, length: number): Promise<Uint8Array>;
}

/** Messages larger than inbound mail's cap are skipped, not parsed. */
export const MAX_IMPORT_MESSAGE_BYTES = 25 * 1024 * 1024;
/** A ZIP is read whole, so it has to fit in a Worker's memory. */
export const MAX_IMPORT_ZIP_BYTES = 100 * 1024 * 1024;
/** How much of an mbox is read before searching for a message boundary. */
const MBOX_WINDOW_BYTES = 512 * 1024;
/** Extra bytes read past the message cap, so the boundary that ends an oversize message can be found. */
const OVERSIZE_SLACK_BYTES = 256 * 1024;

const LF = 0x0a;

export type MboxMessage = { bytes: Uint8Array; next: number } | { oversize: true; next: number };

function concat(parts: Uint8Array[], total: number): Uint8Array {
	if (parts.length === 1) return parts[0]!;
	const out = new Uint8Array(total);
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

/** Index of the "\n" that precedes the next "From " line, or -1. */
function findBoundary(bytes: Uint8Array, from: number): number {
	for (let i = Math.max(1, from); i + 5 <= bytes.length; i++) {
		if (bytes[i] !== LF) continue;
		if (bytes[i + 1] !== 0x46 || bytes[i + 2] !== 0x72 || bytes[i + 3] !== 0x6f || bytes[i + 4] !== 0x6d || bytes[i + 5] !== 0x20) continue;
		return i;
	}
	return -1;
}

/**
 * The next complete message starting at `offset` (the first is always treated as
 * the start of a message) and where the one after it starts. `null` at the end.
 * An oversize message is reported without its bytes; the caller counts it as skipped.
 */
export async function nextMboxMessage(reader: ImportReader, offset: number): Promise<MboxMessage | null> {
	if (offset >= reader.size) return null;

	const parts: Uint8Array[] = [];
	let buffered = 0;
	let request = Math.min(MBOX_WINDOW_BYTES, reader.size - offset);
	for (;;) {
		const chunk = await reader.read(offset + buffered, request);
		if (!chunk.length) break;
		parts.push(chunk);
		buffered += chunk.length;

		// "From " at the very start of the file is the separator line, not a boundary.
		const bytes = concat(parts, buffered);
		const boundary = findBoundary(bytes, 1);
		const atEnd = offset + buffered >= reader.size;
		if (boundary >= 0) {
			return { bytes: prepareMboxMessage(bytes.slice(0, boundary)), next: offset + boundary + 1 };
		}
		if (atEnd) return { bytes: prepareMboxMessage(bytes), next: reader.size };
		if (buffered > MAX_IMPORT_MESSAGE_BYTES + OVERSIZE_SLACK_BYTES) {
			// Too big to keep: scan forward for the next boundary and skip the rest.
			const next = await scanForBoundary(reader, offset + buffered, bytes);
			return { oversize: true, next };
		}
		request = Math.min(Math.max(MBOX_WINDOW_BYTES, buffered), reader.size - offset - buffered);
	}
	// A read returned nothing before the reported end: treat what we have as the last message.
	return { bytes: prepareMboxMessage(concat(parts, buffered)), next: reader.size };
}

/** Finds the next "\nFrom " after `at`, carrying a tail so a boundary across reads is seen. */
async function scanForBoundary(reader: ImportReader, at: number, carry: Uint8Array): Promise<number> {
	let tail = carry.subarray(Math.max(0, carry.length - 8));
	while (at < reader.size) {
		const chunk = await reader.read(at, MBOX_WINDOW_BYTES);
		if (!chunk.length) break;
		const bytes = concat([tail, chunk], tail.length + chunk.length);
		const boundary = findBoundary(bytes, Math.max(1, tail.length - 8));
		if (boundary >= 0) {
			const absolute = at - tail.length + boundary;
			return absolute + 1;
		}
		tail = bytes.subarray(Math.max(0, bytes.length - 8));
		at += chunk.length;
	}
	return reader.size;
}

// ---- ZIP -------------------------------------------------------------------

export interface ZipEntryInfo {
	/** The name as stored (untrusted). */
	name: string;
	compression: number;
	compressedOffset: number;
	compressedSize: number;
	uncompressedSize: number;
	encrypted: boolean;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

function u16(bytes: Uint8Array, at: number): number {
	return bytes[at]! | (bytes[at + 1]! << 8);
}

function u32(bytes: Uint8Array, at: number): number {
	return (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0;
}

/** Reads the central directory. Throws when the file isn't a single-disk, non-ZIP64 archive. */
export function listZipEntries(bytes: Uint8Array): ZipEntryInfo[] {
	if (bytes.length < 22) throw new Error("This file isn't a ZIP archive");
	let eocd = -1;
	const earliest = Math.max(0, bytes.length - 22 - 0xffff);
	for (let i = bytes.length - 22; i >= earliest; i--) {
		if (u32(bytes, i) === EOCD) {
			eocd = i;
			break;
		}
	}
	if (eocd < 0) throw new Error("This file isn't a ZIP archive");

	const count = u16(bytes, eocd + 10);
	const centralOffset = u32(bytes, eocd + 16);
	if (count === 0xffff || centralOffset === 0xffffffff) throw new Error("ZIP64 archives aren't supported");
	if (centralOffset >= bytes.length) throw new Error("This ZIP file is damaged");

	const entries: ZipEntryInfo[] = [];
	const decoder = new TextDecoder();
	let at = centralOffset;
	for (let i = 0; i < count; i++) {
		if (at + 46 > bytes.length || u32(bytes, at) !== CENTRAL) throw new Error("This ZIP file is damaged");
		const flags = u16(bytes, at + 8);
		const compression = u16(bytes, at + 10);
		const compressedSize = u32(bytes, at + 20);
		const uncompressedSize = u32(bytes, at + 24);
		const nameLength = u16(bytes, at + 28);
		const extraLength = u16(bytes, at + 30);
		const commentLength = u16(bytes, at + 32);
		const localOffset = u32(bytes, at + 42);
		const nameEnd = at + 46 + nameLength;
		if (nameEnd > bytes.length) throw new Error("This ZIP file is damaged");
		const name = decoder.decode(bytes.subarray(at + 46, nameEnd));

		if (localOffset + 30 > bytes.length || u32(bytes, localOffset) !== LOCAL) throw new Error("This ZIP file is damaged");
		const localName = u16(bytes, localOffset + 26);
		const localExtra = u16(bytes, localOffset + 28);
		const dataOffset = localOffset + 30 + localName + localExtra;
		if (dataOffset + compressedSize > bytes.length) throw new Error("This ZIP file is damaged");

		entries.push({
			name,
			compression,
			compressedOffset: dataOffset,
			compressedSize,
			uncompressedSize,
			encrypted: (flags & 1) !== 0,
		});
		at = nameEnd + extraLength + commentLength;
	}
	return entries;
}

/** The last path segment of an entry name, or null when the path is unsafe or not an .eml file. */
export function emailEntryName(raw: string): string | null {
	const name = raw.replace(/\\/g, "/");
	if (!name || name.endsWith("/")) return null;
	// Absolute paths, drive letters and parent traversal never reach the mailbox.
	if (name.startsWith("/") || /^[a-z]:/i.test(name) || name.split("/").some((part) => part === "..")) return null;
	const base = name.split("/").pop() ?? "";
	if (!base.toLowerCase().endsWith(".eml")) return null;
	return base;
}

/** Inflating past the per-message cap is a skipped entry, not a failed import. */
export class ZipEntryTooLargeError extends Error {
	constructor() {
		super("This entry is larger than the import limit");
		this.name = "ZipEntryTooLargeError";
	}
}

/**
 * Decompresses one entry without trusting its central-directory size. The
 * declared `uncompressedSize` is only a hint an attacker controls, so the
 * inflater writes into a buffer capped at `maxBytes + 1`: fflate truncates to
 * the supplied buffer, and a full buffer means the real stream exceeded the cap.
 */
export function inflateZipEntry(
	zip: Uint8Array,
	entry: ZipEntryInfo,
	maxBytes: number = MAX_IMPORT_MESSAGE_BYTES,
): Uint8Array {
	if (entry.encrypted) throw new Error("This entry is encrypted");
	const data = zip.subarray(entry.compressedOffset, entry.compressedOffset + entry.compressedSize);
	if (entry.compression === 0) {
		if (data.byteLength > maxBytes) throw new ZipEntryTooLargeError();
		return data.slice();
	}
	if (entry.compression === 8) {
		const out = new Uint8Array(maxBytes + 1);
		const result = inflateSync(data, { out });
		if (result.byteLength > maxBytes) throw new ZipEntryTooLargeError();
		return result;
	}
	throw new Error(`Unsupported ZIP compression (${entry.compression})`);
}

// ---- Labels ----------------------------------------------------------------

/** Split Amazon/Gmail's comma-separated label list, respecting double quotes. */
export function splitLabelList(value: string): string[] {
	const out: string[] = [];
	let current = "";
	let quoted = false;
	for (let i = 0; i < value.length; i++) {
		const ch = value[i]!;
		if (ch === '"') {
			if (quoted && value[i + 1] === '"') {
				current += '"';
				i++;
			} else quoted = !quoted;
		} else if (ch === "," && !quoted) {
			out.push(current.trim());
			current = "";
		} else current += ch;
	}
	out.push(current.trim());
	return out.filter(Boolean);
}

export interface ImportLabelMap {
	/** System label IDs the message carries. */
	system: string[];
	/** Names of user labels to create or reuse, in order. */
	users: string[];
	/** No UNREAD label. */
	read: boolean;
	/** STARRED, from `\Flagged` or a Starred label. */
	starred: boolean;
}

const SYSTEM_BY_LABEL: Record<string, string> = {
	inbox: SystemLabel.INBOX,
	sent: SystemLabel.SENT,
	draft: SystemLabel.DRAFT,
	drafts: SystemLabel.DRAFT,
	spam: SystemLabel.SPAM,
	junk: SystemLabel.SPAM,
	trash: SystemLabel.TRASH,
	starred: SystemLabel.STARRED,
	important: SystemLabel.IMPORTANT,
};

/** Gmail's categories become ordinary user labels. */
const CATEGORY_LABELS: Record<string, string> = {
	"category personal": "Personal",
	"category social": "Social",
	"category promotions": "Promotions",
	"category updates": "Updates",
	"category forums": "Forums",
};

/** Mailbox states that don't describe where the message was. */
const IGNORED_LABELS = new Set(["outbox", "snoozed", "muted", "screener", "opened", "seen", "unread", "\\seen", "\\flagged"]);

/**
 * Turns `X-Gmail-Labels`/`X-Mailbox-Labels` and mbox status flags into labels.
 * A message with no folder label is archived; one with no header at all defaults
 * to the Inbox, which is what a bare RFC 5322 file means.
 */
export function mapImportLabels(labelHeader: string | null, statusFlags: string | null): ImportLabelMap {
	const names = labelHeader === null ? null : splitLabelList(labelHeader);
	const system = new Set<string>();
	const users: string[] = [];
	let read = /[Rr]/.test(statusFlags ?? "");
	let starred = /[Ff]/.test(statusFlags ?? "");
	let explicitUnread = false;

	if (names === null) {
		system.add(SystemLabel.INBOX);
	} else {
		for (const name of names) {
			const key = name.toLowerCase();
			if (key === "opened" || key === "seen" || key === "\\seen") {
				read = true;
				continue;
			}
			if (key === "unread") {
				explicitUnread = true;
				continue;
			}
			if (key === "\\flagged") {
				starred = true;
				continue;
			}
			const category = CATEGORY_LABELS[key];
			if (category) {
				if (!users.includes(category)) users.push(category);
				continue;
			}
			const systemId = SYSTEM_BY_LABEL[key];
			if (systemId) {
				system.add(systemId);
				if (systemId === SystemLabel.STARRED) starred = true;
				continue;
			}
			if (IGNORED_LABELS.has(key) || !name) continue;
			if (!users.includes(name)) users.push(name);
		}
	}

	const unread = explicitUnread || (!read && system.has(SystemLabel.INBOX));
	return { system: [...system], users, read: !unread, starred };
}
