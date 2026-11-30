import { Hono } from "hono";
import { z } from "zod";
import type { TrackingSettings, TrackingSettingsUpdate } from "../../shared/extensions";
import { type AppEnv, parseBody } from "../../workers/api/common";
import { getRegistry } from "../../workers/registry/RegistryDO";
import { isTrackingReady } from "./pixel";

const SettingsBody = z.object({
	enabled: z.boolean().optional(),
	trackByDefault: z.boolean().optional(),
});

interface StoredTrackingSettings {
	trackByDefault: boolean;
}

/** Each user's Open Tracking preference. The secret itself is an environment binding. */
export async function getTrackingSettings(env: Env, email: string): Promise<TrackingSettings> {
	const row = await getRegistry(env).getUserExtension(email, "tracking");
	const stored: StoredTrackingSettings = { trackByDefault: false, ...(row ? (JSON.parse(row.settings) as Partial<StoredTrackingSettings>) : {}) };
	return { enabled: row?.enabled ?? false, trackByDefault: stored.trackByDefault, ready: isTrackingReady(env) };
}

export async function saveTrackingSettings(env: Env, email: string, update: TrackingSettingsUpdate): Promise<TrackingSettings> {
	const current = await getTrackingSettings(env, email);
	const next = {
		enabled: update.enabled ?? current.enabled,
		trackByDefault: update.trackByDefault ?? current.trackByDefault,
	};
	await getRegistry(env).saveUserExtension(email, "tracking", {
		enabled: next.enabled,
		settings: JSON.stringify({ trackByDefault: next.trackByDefault } satisfies StoredTrackingSettings),
		secret: null,
	});
	return { ...next, ready: current.ready };
}

export const trackingRoutes = new Hono<AppEnv>();

trackingRoutes.get("/", async (c) => c.json<TrackingSettings>(await getTrackingSettings(c.env, c.get("identity").email)));

trackingRoutes.put("/", async (c) => {
	const update = await parseBody(c.req.raw, SettingsBody);
	return c.json<TrackingSettings>(await saveTrackingSettings(c.env, c.get("identity").email, update));
});
