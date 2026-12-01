import { getMailbox } from "../../workers/mailbox/MailboxDO";
import { authenticate } from "../../workers/auth/access";
import { getRegistry } from "../../workers/registry/RegistryDO";
import { isTrackingReady, pixelResponse, verifyTrackingToken } from "./pixel";
import { clickRedirect, isSafeClickTarget, verifyClickToken } from "./click";

/** `/t/<mailboxId>/<messageId>.<sig>.gif` */
const PIXEL_PATH = /^\/t\/([0-9a-f-]{36})\/([0-9a-f-]{36})\.([A-Za-z0-9_-]{22})\.gif$/;
/** `/c/<mailboxId>/<messageId>.<sig>` */
const CLICK_PATH = /^\/c\/([0-9a-f-]{36})\/([0-9a-f-]{36})\.([A-Za-z0-9_-]{22})$/;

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

/**
 * The public Click Tracking redirect. Like the pixel it is unauthenticated: a
 * recipient's browser follows a mail link without an Access session. The token
 * binds the mailbox, the message and the target, so an invented URL records
 * nothing and only http(s) destinations are ever redirected to.
 *
 * A signed-in reader following their own link is not counted: when the request
 * carries an Access token and that person can open the mailbox, no event is
 * written. A token we can't verify is treated as an ordinary recipient.
 */
export async function handleClick(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	if (request.method !== "GET" && request.method !== "HEAD") {
		return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
	}
	const url = new URL(request.url);
	const home = new URL("/", url.origin).toString();
	const match = CLICK_PATH.exec(url.pathname);
	const target = url.searchParams.get("u");
	if (!match || !target || !isSafeClickTarget(target) || !isTrackingReady(env)) return clickRedirect(home);

	const [, mailboxId, messageId, token] = match;
	if (!(await verifyClickToken(env.TRACKING_SECRET, mailboxId, messageId, target, token))) return clickRedirect(home);

	// Redirecting is what the recipient asked for; recording is best-effort.
	const destination = new URL(target).toString();
	if (request.method === "GET" && !(await isSelfClick(request, env, mailboxId))) {
		let allowed = true;
		if (env.TRACK_LIMITER) {
			const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
			try {
				allowed = (await env.TRACK_LIMITER.limit({ key: ip })).success;
			} catch (err) {
				console.warn("Click tracking rate limiter failed", String(err));
				allowed = false;
			}
		}
		if (allowed) {
			ctx.waitUntil(
				getMailbox(env, mailboxId)
					.recordClick(messageId, target)
					.catch((err) => console.warn("Click tracking failed", String(err))),
			);
		}
	}
	return clickRedirect(destination);
}

/** Whether this click is the mailbox's own user opening their own link. */
async function isSelfClick(request: Request, env: Env, mailboxId: string): Promise<boolean> {
	if (!request.headers.get("Cf-Access-Jwt-Assertion")) return false;
	try {
		const identity = await authenticate(request, env);
		return !!(await getRegistry(env).roleFor(mailboxId, identity.email, identity.isAdmin));
	} catch {
		// A stale token or a request not going through Access: count it as a recipient.
		return false;
	}
}
