import { getMailbox } from "../../workers/mailbox/MailboxDO";
import { isTrackingReady, pixelResponse, verifyTrackingToken } from "./pixel";

/** `/t/<mailboxId>/<messageId>.<sig>.gif` */
const PIXEL_PATH = /^\/t\/([0-9a-f-]{36})\/([0-9a-f-]{36})\.([A-Za-z0-9_-]{22})\.gif$/;

/**
 * The public Open Tracking pixel. It is deliberately unauthenticated: mail
 * clients cannot present a Cloudflare Access token. The token is verified
 * before the mailbox Durable Object is addressed, so an invented URL cannot
 * instantiate arbitrary objects.
 *
 * Every outcome returns the same GIF. Invalid tokens, drafts and overdue hits
 * simply record nothing.
 */
export async function handleTracking(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	const head = request.method === "HEAD";
	if (!head && request.method !== "GET") {
		return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
	}

	const match = PIXEL_PATH.exec(new URL(request.url).pathname);
	if (!match || !isTrackingReady(env)) return pixelResponse({ head });
	const [, mailboxId, messageId, token] = match;
	if (!(await verifyTrackingToken(env.TRACKING_SECRET, mailboxId, messageId, token))) return pixelResponse({ head });

	// The limiter binding is optional (tests, older deployments). If it fails,
	// record nothing rather than turn a mail client's image load into a 500.
	if (env.TRACK_LIMITER) {
		const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
		try {
			const { success } = await env.TRACK_LIMITER.limit({ key: ip });
			if (!success) return pixelResponse({ head });
		} catch (err) {
			console.warn("Open tracking rate limiter failed", String(err));
			return pixelResponse({ head });
		}
	}

	if (!head) {
		ctx.waitUntil(
			getMailbox(env, mailboxId)
				.recordOpen(messageId)
				.catch((err) => console.warn("Open tracking failed", String(err))),
		);
	}
	return pixelResponse({ head });
}
