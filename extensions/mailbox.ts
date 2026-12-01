import type { MailboxRole } from "../shared/api";
import type { AppContext } from "../workers/api/common";
import { HttpError } from "../workers/lib/http";
import { getRegistry } from "../workers/registry/RegistryDO";

const ROLE_RANK: Record<MailboxRole, number> = { viewer: 1, member: 2, owner: 3 };

/**
 * The role this user has in a mailbox, or 404 (IDs aren't probeable).
 * Routes under /api/mailboxes get this from the core middleware; extension routes
 * live under /api/extensions, so they check for themselves before touching mail.
 * Pass `minimum` for anything that changes state: a viewer is read-only, and the
 * core middleware's rule does not apply outside /api/mailboxes.
 */
export async function requireMailboxRole(c: AppContext, mailboxId: string, minimum: MailboxRole = "viewer"): Promise<MailboxRole> {
	const { email, isAdmin } = c.get("identity");
	const role = await getRegistry(c.env).roleFor(mailboxId, email, isAdmin);
	if (!role) throw new HttpError(404, "Mailbox not found");
	if (ROLE_RANK[role] < ROLE_RANK[minimum]) throw new HttpError(403, "This mailbox is read-only for you");
	return role;
}
