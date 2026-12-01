import type { Config } from "@react-router/dev/config";

/**
 * `DEMO=1` runs the local demo (see app/demo/): a single-page app with an
 * in-browser fake backend, served on localhost only.
 */
const demo = !!process.env.DEMO;

export default {
	// The Worker renders pages on the server; the demo has no server.
	ssr: !demo,
	// The whole (small) route manifest ships with the page, so the installed app can move
	// between screens offline instead of asking the server for the next route.
	routeDiscovery: { mode: "initial" },
} satisfies Config;
