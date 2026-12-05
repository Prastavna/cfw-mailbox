/**
 * R2's `put` wants a stream of known length. A mailbox export is not known up
 * front, so write it through a multipart upload in 8 MiB parts instead: memory
 * stays flat and a mailbox of any size fits the 10,000-part limit.
 */
const PART_BYTES = 8 * 1024 * 1024;

function concat(parts: Uint8Array[], total: number): Uint8Array {
	const out = new Uint8Array(total);
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

export async function putStream(
	bucket: R2Bucket,
	key: string,
	stream: ReadableStream<Uint8Array>,
	options: { httpMetadata?: R2HTTPMetadata } = {},
): Promise<void> {
	const upload = await bucket.createMultipartUpload(key, options);
	const parts: R2UploadedPart[] = [];
	let pending: Uint8Array[] = [];
	let pendingBytes = 0;
	try {
		const reader = stream.getReader();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			let offset = 0;
			while (offset < value.length) {
				const take = Math.min(PART_BYTES - pendingBytes, value.length - offset);
				pending.push(value.subarray(offset, offset + take));
				pendingBytes += take;
				offset += take;
				if (pendingBytes === PART_BYTES) {
					parts.push(await upload.uploadPart(parts.length + 1, concat(pending, pendingBytes)));
					pending = [];
					pendingBytes = 0;
				}
			}
		}
		if (pendingBytes) parts.push(await upload.uploadPart(parts.length + 1, concat(pending, pendingBytes)));
		if (!parts.length) {
			await upload.abort();
			await bucket.put(key, new Uint8Array(0), options);
			return;
		}
		await upload.complete(parts);
	} catch (err) {
		await upload.abort().catch(() => {});
		throw err;
	}
}
