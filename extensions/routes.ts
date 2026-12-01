import { Hono } from "hono";
import type { AppEnv } from "../workers/api/common";
import { EXTENSIONS_SERVER, listExtensions } from "./registry";

/** /api/extensions: the list for this user, and each extension's own routes below it. */
export const extensionRoutes = new Hono<AppEnv>();

extensionRoutes.get("/", async (c) => c.json(await listExtensions(c.env, c.get("identity").email)));

for (const { id, routes } of EXTENSIONS_SERVER) extensionRoutes.route(`/${id}`, routes);
