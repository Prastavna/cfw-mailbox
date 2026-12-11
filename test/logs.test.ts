import { exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

afterEach(() => {
	vi.restoreAllMocks();
});

describe("request IDs and structured error logs", () => {
	it("puts X-Request-Id on a successful API answer", async () => {
		const response = await call("/api/health");
		expect(response.status).toBe(200);
		expect(response.headers.get("x-request-id")).toMatch(UUID);
	});

	it("logs one JSON line with the request ID and keeps secrets out", async () => {
		const lines: string[] = [];
		vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
			if (typeof args[0] === "string") lines.push(args[0]);
		});

		const response = await call("/api/admin/domains?token=super-secret-value", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ domain: "not a domain", body: "private mail body" }),
		});
		expect(response.status).toBe(400);
		const requestId = response.headers.get("x-request-id");
		expect(requestId).toMatch(UUID);

		const logged = lines.map((line) => JSON.parse(line) as Record<string, unknown>).find((line) => line.message === "request failed");
		expect(logged).toMatchObject({
			level: "warn",
			requestId,
			method: "POST",
			path: "/api/admin/domains",
			status: 400,
		});
		const serialized = JSON.stringify(logged);
		expect(serialized).not.toContain("super-secret-value");
		expect(serialized).not.toContain("private mail body");
	});
});
