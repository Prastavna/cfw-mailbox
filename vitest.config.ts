import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export const TEST_ADMIN = "admin@example.test";

export default defineConfig({
	plugins: [
		cloudflareTest({
			main: "./test/worker.ts",
			wrangler: { configPath: "./wrangler.jsonc" },
			remoteBindings: false,
			miniflare: {
				bindings: {
					AUTH_MODE: "dev",
					DEV_USER_EMAIL: TEST_ADMIN,
					ADMIN_EMAILS: TEST_ADMIN,
					ENCRYPTION_KEY: "test-encryption-key-0123456789",
					TRACKING_SECRET: "test-tracking-secret-0123456789",
					TRACK_BY_DEFAULT_DOMAINS: "school.example",
					// The reply webhook is optional; tests that tag an address replace webhookTransport.
					REPLY_WEBHOOK_URL: "https://hooks.example.test/reply",
					REPLY_WEBHOOK_SECRET: "test-webhook-secret",
					// test/load.test.ts is slow; run it alone with LOAD_TEST=1.
					LOAD_TEST: process.env.LOAD_TEST ?? "",
				},
				// Tests make many requests as one user; test/hardening.test.ts covers the 429 path.
				ratelimits: {
					API_LIMITER: { namespace_id: "41001", simple: { limit: 1_000_000, period: 60 } },
					HEAVY_LIMITER: { namespace_id: "41002", simple: { limit: 1_000_000, period: 60 } },
					AI_LIMITER: { namespace_id: "41003", simple: { limit: 1_000_000, period: 60 } },
					TRACK_LIMITER: { namespace_id: "41004", simple: { limit: 1_000_000, period: 60 } },
				},
			},
		}),
	],
	test: {
		include: ["test/**/*.test.ts"],
		// The first request in each file cold-starts the Worker (which now bundles the AI SDK);
		// with every file starting at once, that can take longer than the 5 s default.
		testTimeout: 20_000,
		// Extension fixtures do the same cold start inside beforeEach.
		hookTimeout: 20_000,
		// pnpm exec vitest run --coverage (needs @vitest/coverage-v8@4.1.12)
		coverage: {
			provider: "v8",
			reporter: ["text", "html"],
			include: ["workers/**/*.ts", "shared/**/*.ts"],
			exclude: ["**/*.d.ts"],
			thresholds: {
				statements: 60,
				branches: 50,
				functions: 60,
				lines: 60,
			},
		},
	},
});
