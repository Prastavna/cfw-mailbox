import { normalizeAddress } from "../../shared/address";

/**
 * Mail may be addressed to `user+tag@domain` (plus addressing, or subaddressing).
 * The mailbox is `user@domain`; the tag is handed to the optional reply webhook, so an
 * external service can match the message to whatever sent it. Tags are kept as sent
 * (they may be opaque identifiers); only the mailbox address is normalised.
 */
const SUBADDRESS = /^([^+@\s]+)\+([^@\s]+)@([^@\s]+)$/;

/** `user+tag@domain` → `{ address: "user@domain", tag: "tag" }`. */
export function splitSubaddress(address: string): { address: string; tag: string | null } {
	const trimmed = address.trim();
	const match = SUBADDRESS.exec(trimmed);
	return match
		? { address: normalizeAddress(`${match[1]}@${match[3]}`), tag: match[2]! }
		: { address: normalizeAddress(trimmed), tag: null };
}
