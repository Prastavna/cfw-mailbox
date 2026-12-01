import type { AppContext } from "../workers/api/common";
import { HttpError } from "../workers/lib/http";
import { getRegistry } from "../workers/registry/RegistryDO";

/**
 * The role this user has in a mailbox, or 404 (IDs aren't probeable).
 * Routes under /api/mailboxes get this from the core middleware; extension routes
 * live under /api/extensions, so they check for themselves before touching mail.
 */
export async function requireMailboxRole(c: AppContext, mailboxId: string) {
	const { email, isAdmin } = c.get("identity");
	const role = await getRegistry(c.env).roleFor(mailboxId, email, isAdmin);
	if (!role) throw new HttpError(404, "Mailbox not found");
	return role;
}
