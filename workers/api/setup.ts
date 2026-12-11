import type { SetupCheck, SetupStatus } from "../../shared/api";
import { adminEmails } from "../auth/access";
import { getMailbox } from "../mailbox/MailboxDO";
import { getRegistry } from "../registry/RegistryDO";
import { EMAIL_EVENTS_QUEUE, emailEventQueueStatus } from "./events-setup";

/**
 * The first-run checklist. It reports configuration and real activity, not
 * secrets. Receiving and sending are proven only by mail that actually arrived
 * or left. When the operator sets the events token, it also asks the Cloudflare
 * API whether this deployment's queue exists; it sends no mail data.
 */
export async function getSetupStatus(env: Env): Promise<SetupStatus> {
	const registry = getRegistry(env);
	const [domains, mailboxes, registryAdmins] = await Promise.all([
		registry.listDomains(),
		registry.listMailboxes(),
		registry.listAdmins(),
	]);
	const admins = adminEmails(env);
	const checks: SetupCheck[] = [];

	// 1. Access
	if ((env.AUTH_MODE || "access") === "dev") {
		checks.push({
			id: "access",
			title: "Cloudflare Access",
			detail: "Local development uses the dev sign-in. Production needs Access.",
			state: "info",
			href: null,
		});
	} else if (env.ACCESS_TEAM_DOMAIN?.trim() && env.ACCESS_AUD?.trim()) {
		checks.push({
			id: "access",
			title: "Cloudflare Access",
			detail: "The Worker verifies the Access token for every request.",
			state: "done",
			href: null,
		});
	} else {
		checks.push({
			id: "access",
			title: "Cloudflare Access",
			detail: "Enable Access on the Worker and set ACCESS_TEAM_DOMAIN and ACCESS_AUD. Until then, every request is refused.",
			state: "todo",
			href: null,
		});
	}

	// 2. Administrator
	const adminCount = admins.size + registryAdmins.length;
	checks.push({
		id: "administrator",
		title: "Administrator",
		detail: adminCount ? `${adminCount} administrator${adminCount === 1 ? "" : "s"} configured.` : "Add an address to ADMIN_EMAILS.",
		state: adminCount ? "done" : "todo",
		href: "/admin",
	});

	// 3. Encryption key
	checks.push({
		id: "encryption",
		title: "Encryption key",
		detail: env.ENCRYPTION_KEY?.trim()
			? "AI provider keys and webhook secrets can be encrypted."
			: "Set ENCRYPTION_KEY. Without it, AI keys and webhook secrets cannot be stored.",
		state: env.ENCRYPTION_KEY?.trim() ? "done" : "todo",
		href: null,
	});

	// 4. R2
	try {
		await env.BUCKET.list({ limit: 1 });
		checks.push({ id: "r2", title: "R2 bucket", detail: "The bucket answers.", state: "done", href: null });
	} catch (err) {
		checks.push({
			id: "r2",
			title: "R2 bucket",
			detail: `The bucket did not answer: ${err instanceof Error ? err.message : String(err)}`,
			state: "warn",
			href: null,
		});
	}

	// 5. Queues. Without the operator token this is informational; with it, the
	// checklist asks the account whether the queue really exists.
	const queue = await emailEventQueueStatus(env);
	if (!queue.configured) {
		checks.push({
			id: "queue",
			title: "Delivery-events queue",
			detail: `The deploy creates ${EMAIL_EVENTS_QUEUE}. Set EVENTS_SETUP_TOKEN and CLOUDFLARE_ACCOUNT_ID to confirm it here.`,
			state: "info",
			href: "/admin",
		});
	} else if (queue.found) {
		checks.push({
			id: "queue",
			title: "Delivery-events queue",
			detail: `${EMAIL_EVENTS_QUEUE} exists in this account. Subscribe sending domains under Delivery events.`,
			state: "done",
			href: "/admin",
		});
	} else {
		checks.push({
			id: "queue",
			title: "Delivery-events queue",
			detail: `Could not confirm ${EMAIL_EVENTS_QUEUE}: ${queue.error ?? "not found"}. Run pnpm run setup:queues, then refresh.`,
			state: "warn",
			href: "/admin",
		});
	}

	// 6. Domains and mailboxes
	checks.push({
		id: "domains",
		title: "Domain",
		detail: domains.length ? `${domains.length} domain${domains.length === 1 ? "" : "s"} configured.` : "Add a domain.",
		state: domains.length ? "done" : "todo",
		href: "/admin",
	});
	checks.push({
		id: "mailboxes",
		title: "Mailbox",
		detail: mailboxes.length ? `${mailboxes.length} mailbox${mailboxes.length === 1 ? "" : "es"} configured.` : "Create the first mailbox.",
		state: mailboxes.length ? "done" : "todo",
		href: "/admin",
	});

	// 7. Real receiving and sending. Ask every mailbox, like the domain health
	// view, so activity in a later mailbox is not missed. A mailbox that cannot
	// answer is not proof that the feature is broken.
	const activity = await Promise.all(
		mailboxes.map(async (mailbox) => {
			try {
				return await getMailbox(env, mailbox.id).activity();
			} catch {
				return { lastReceivedAt: null, lastSentAt: null };
			}
		}),
	);
	const received = activity.some((entry) => entry.lastReceivedAt !== null);
	const sent = activity.some((entry) => entry.lastSentAt !== null);
	checks.push({
		id: "receiving",
		title: "Receiving mail",
		detail: received
			? "Mail has arrived. Email Routing and the MX records work."
			: "No mail has arrived yet. Enable Email Routing, point the catch-all at the Worker and send a test message.",
		state: received ? "done" : "todo",
		href: null,
	});
	checks.push({
		id: "sending",
		title: "Sending mail",
		detail: sent
			? "Mail has gone out. Email Service is onboarded for at least one domain."
			: "No mail has gone out yet. Enable Email Service for the sending domain and send a message.",
		state: sent ? "done" : "todo",
		href: mailboxes[0] ? `/mail/${mailboxes[0].id}/inbox` : null,
	});

	// 8. Optional features
	const eventsConfigured = !!(env.EVENTS_SETUP_TOKEN?.trim() && env.CLOUDFLARE_ACCOUNT_ID?.trim());
	checks.push({
		id: "delivery-events",
		title: "Provider delivery events",
		detail: eventsConfigured
			? "The API token is set. Use Delivery events to subscribe each sending domain."
			: "Optional. Set EVENTS_SETUP_TOKEN and CLOUDFLARE_ACCOUNT_ID, or subscribe in the Cloudflare dashboard.",
		state: "info",
		href: "/admin",
	});
	checks.push({
		id: "tracking",
		title: "Open Tracking",
		detail: env.TRACKING_SECRET?.trim()
			? "The tracking secret is set. Add an Access bypass for /t/* and /c/* if Access is on."
			: "Optional. Set TRACKING_SECRET to offer Open Tracking.",
		state: "info",
		href: null,
	});

	const required = checks.filter((check) => check.state !== "info");
	return {
		checks,
		done: required.filter((check) => check.state === "done").length,
		total: required.length,
	};
}
