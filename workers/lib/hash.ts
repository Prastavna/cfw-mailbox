/**
 * Message content hashes.
 *
 * A Message-ID is not always unique in the real world: lists, forwards and
 * broken senders repeat it for different messages. Mailbox dedupe therefore
 * compares the content hash as well, so a redelivery is skipped while a
 * distinct message with a reused Message-ID is still stored.
 */
export async function sha256Hex(data: BufferSource | Uint8Array, bytes = 32): Promise<string> {
	// A Uint8Array is always a valid BufferSource at runtime; the cast only
	// narrows the DOM type's ArrayBuffer requirement for TypeScript.
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data as unknown as BufferSource));
	let hex = "";
	for (const byte of digest.subarray(0, bytes)) hex += byte.toString(16).padStart(2, "0");
	return hex;
}

/** The hash stored on a message. Full length, so two messages are unlikely to collide. */
export function contentHash(bytes: Uint8Array): Promise<string> {
	return sha256Hex(bytes, 32);
}
