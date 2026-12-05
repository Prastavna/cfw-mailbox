import { HttpError } from "../lib/http";
import type { MailboxDO } from "./MailboxDO";

/** The header or MCP argument that makes a retried send return the first answer. */
const KEY_PATTERN = /^[\x21-\x7e]{1,200}$/;

/** Reads and validates `Idempotency-Key`; null when the request didn't send one. */
export function readIdempotencyKey(request: Request): string | null {
	return parseIdempotencyKey(request.headers.get("idempotency-key"));
}

export function parseIdempotencyKey(raw: string | null | undefined): string | null {
	if (raw === null || raw === undefined || raw === "") return null;
	const key = raw.trim();
	if (!KEY_PATTERN.test(key)) {
		throw new HttpError(400, "Idempotency-Key must be 1–200 visible ASCII characters");
	}
	return key;
}

/**
 * Runs a send once per key. A replay returns the stored value and status; a
 * refusal or failure releases the reservation so the caller can retry. The
 * reservation is mailbox-scoped, so the same key on another mailbox is separate.
 */
export async function runIdempotent<T>(
	stub: DurableObjectStub<MailboxDO>,
	key: string | null,
	operation: string,
	perform: () => Promise<{ value: T; status: number }>,
): Promise<{ value: T; status: number; replayed: boolean }> {
	if (!key) return { ...(await perform()), replayed: false };

	const beginning = await stub.beginIdempotent(key, operation);
	if (!beginning.ok) throw new HttpError(beginning.code === "conflict" ? 409 : 400, beginning.message);
	if (beginning.value.state === "pending") {
		throw new HttpError(409, "A request with this Idempotency-Key is already in progress");
	}
	if (beginning.value.state === "done") {
		return {
			value: JSON.parse(beginning.value.body) as T,
			status: beginning.value.status,
			replayed: true,
		};
	}

	try {
		const outcome = await perform();
		await stub.finishIdempotent(key, outcome.status, JSON.stringify(outcome.value));
		return { ...outcome, replayed: false };
	} catch (err) {
		await stub.abandonIdempotent(key);
		throw err;
	}
}
