import type { WebhookEvent } from "../../shared/webhooks";
import { getRegistry } from "../registry/RegistryDO";

/**
 * How a mailbox passes its outbox rows to the directory for fan-out. Tests
 * replace `send` with something that fails, to prove the cursor only advances
 * after the directory has accepted the batch.
 */
export const webhookEnqueue = {
	send: (env: Env, mailboxId: string, events: WebhookEvent[]): Promise<number> =>
		getRegistry(env).enqueueWebhookEvents(mailboxId, events),
};
