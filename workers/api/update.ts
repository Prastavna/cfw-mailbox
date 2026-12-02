import { Hono } from "hono";
import { z } from "zod";
import type { UpdateInfo } from "../../shared/api";
import { APP_VERSION, isNewer } from "../../shared/version";
import { fetchLatestRelease, type ReleaseCheck } from "../lib/releases";
import { getRegistry, type RegistryDO } from "../registry/RegistryDO";
import { type AppEnv, parseBody } from "./common";

/**
 * Update check: which release is this build, and is there a newer one?
 *
 * Mounted under /api/admin, so only administrators ask and only administrators
 * see the dot in the sidebar. The GitHub response is cached in the registry
 * Durable Object: one outbound request per deployment per six hours, and none
 * at all if UPDATE_CHECK is "off".
 */

/** A successful check is reused this long; a failure is retried sooner than that. */
const OK_CACHE_MS = 6 * 60 * 60 * 1000;
const FAILED_CACHE_MS = 10 * 60 * 1000;
const SEEN_FLAG = "update_seen";

interface CachedCheck {
	ok: boolean;
	release: ReleaseCheck["release"];
	unreachable: boolean;
}

type Check = CachedCheck & { checkedAt: number };

export const updateRoutes = new Hono<AppEnv>();

updateRoutes.get("/", async (c) => {
	const identity = c.get("identity");
	const registry = getRegistry(c.env);
	const seen = await registry.getFlag(identity.email, SEEN_FLAG);
	// "Check again" asks GitHub now instead of reusing the six-hour answer.
	const check = await checkForRelease(c.env, registry, c.req.query("fresh") === "1");
	const release = check?.release ?? null;
	const latest = release?.version ?? null;
	const info: UpdateInfo = {
		current: APP_VERSION,
		latest,
		releaseUrl: release?.url ?? null,
		publishedAt: release?.publishedAt ?? null,
		available: latest ? isNewer(latest, APP_VERSION) : false,
		advisory: release?.advisory ?? false,
		notes: release?.notes ?? null,
		seen,
		checkedAt: check?.checkedAt ?? 0,
		// GitHub answering "no release yet" is a good check; only a failed request is not.
		ok: check?.ok ?? false,
		error: c.env.UPDATE_CHECK === "off" ? "Update check is off" : check && !check.ok ? "Couldn't reach GitHub" : undefined,
		deployedAt: c.env.CF_VERSION_METADATA?.timestamp ?? null,
	};
	return c.json(info);
});

const SeenBody = z.object({ version: z.string().trim().max(40).regex(/^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/) });

// Opening Advanced clears the dot for that release, so the nudge is one per version.
updateRoutes.post("/seen", async (c) => {
	const { version } = await parseBody(c.req.raw, SeenBody);
	await getRegistry(c.env).setFlag(c.get("identity").email, SEEN_FLAG, version.replace(/^v/, ""));
	return c.body(null, 204);
});

/** The cached check when it is still fresh, otherwise a new request to GitHub. Null when the check is off. */
async function checkForRelease(env: Env, registry: DurableObjectStub<RegistryDO>, fresh: boolean): Promise<Check | null> {
	if (env.UPDATE_CHECK === "off") return null;
	const now = Date.now();
	const cached = fresh ? null : await registry.getUpdateCache();
	if (cached) {
		const value = readCache(cached.payload);
		// A failed check is retried after a short pause, so a hiccup doesn't hide updates for hours.
		if (value && now - cached.checkedAt < (value.ok ? OK_CACHE_MS : FAILED_CACHE_MS)) {
			return { ...value, checkedAt: cached.checkedAt };
		}
	}
	const checked = await fetchLatestRelease();
	await registry.saveUpdateCache(JSON.stringify(checked), now);
	return { ...checked, checkedAt: now };
}

function readCache(payload: string): CachedCheck | null {
	try {
		const value = JSON.parse(payload) as Partial<CachedCheck>;
		return { ok: value.ok === true, release: value.release ?? null, unreachable: value.unreachable === true };
	} catch {
		return null;
	}
}
