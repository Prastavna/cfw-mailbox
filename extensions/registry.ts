/**
 * The server side of every extension: what the launcher lists, what `/api/extensions`
 * returns, and which routes answer under `/api/extensions/<id>`.
 *
 * To add an extension: create `extensions/<id>/`, export its routes, and add one
 * entry to `EXTENSIONS` in `shared/extensions.ts`, one to this registry, and one to
 * `app/components/extensions/registry.ts`. The `Record<ExtensionId, …>` types make
 * the last two impossible to forget.
 */

import { Hono } from "hono";
import { EXTENSIONS, type ExtensionId, type ExtensionInfo } from "../shared/extensions";
import type { AppEnv } from "../workers/api/common";
import { aiRoutes } from "./ai/routes";
import { getAiSettings, isReady } from "./ai/settings";
import { calendarRoutes, getCalendarSettings } from "./calendar/routes";
import { followUpsRoutes, getFollowUpsSettings } from "./followups/routes";
import { getTemplatesSettings, templatesRoutes } from "./templates/routes";
import { getTrackingSettings, trackingRoutes } from "./tracking/routes";
import { getUnsubscribeSettings, unsubscribeRoutes } from "./unsubscribe/routes";

export interface ExtensionServer {
	id: ExtensionId;
	/** This user's state: whether they turned it on, and whether it can run. */
	status(env: Env, email: string): Promise<{ enabled: boolean; ready: boolean }>;
	/** Mounted at /api/extensions/<id>. */
	routes: Hono<AppEnv>;
}

/** Keyed by ID so a new extension in shared/extensions.ts doesn't type-check until it's here. */
const SERVERS: Record<ExtensionId, Omit<ExtensionServer, "id">> = {
	ai: {
		status: async (env, email) => {
			const ai = await getAiSettings(env, email);
			return { enabled: ai.enabled, ready: isReady(ai) };
		},
		routes: aiRoutes,
	},
	tracking: {
		status: async (env, email) => {
			const tracking = await getTrackingSettings(env, email);
			return { enabled: tracking.enabled, ready: tracking.ready };
		},
		routes: trackingRoutes,
	},
	templates: {
		status: async (env, email) => {
			const templates = await getTemplatesSettings(env, email);
			// Nothing to configure: saving a template is all it takes.
			return { enabled: templates.enabled, ready: true };
		},
		routes: templatesRoutes,
	},
	followups: {
		status: async (env, email) => {
			const followUps = await getFollowUpsSettings(env, email);
			return { enabled: followUps.enabled, ready: true };
		},
		routes: followUpsRoutes,
	},
	unsubscribe: {
		status: async (env, email) => {
			const unsubscribe = await getUnsubscribeSettings(env, email);
			return { enabled: unsubscribe.enabled, ready: true };
		},
		routes: unsubscribeRoutes,
	},
	calendar: {
		status: async (env, email) => {
			const calendar = await getCalendarSettings(env, email);
			return { enabled: calendar.enabled, ready: true };
		},
		routes: calendarRoutes,
	},
};

/** In the declaration order above, which is the launcher's order. */
export const EXTENSIONS_SERVER: ExtensionServer[] = (Object.keys(SERVERS) as ExtensionId[]).map((id) => ({ id, ...SERVERS[id] }));

/** Every extension with this user's status. */
export async function listExtensions(env: Env, email: string): Promise<ExtensionInfo[]> {
	return Promise.all(EXTENSIONS_SERVER.map(async ({ id, status }) => ({ id, ...EXTENSIONS[id], ...(await status(env, email)) })));
}
