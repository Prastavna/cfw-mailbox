import { afterEach, describe, expect, it } from "vitest";
import {
	CloudflareApiError,
	cloudflareApiTransport,
	cloudflareList,
	cloudflareRequest,
} from "../workers/lib/cloudflare-api";

const realFetch = cloudflareApiTransport.fetch;
afterEach(() => {
	cloudflareApiTransport.fetch = realFetch;
});

const reply = (body: unknown, status = 200) =>
	new Response(typeof body === "string" ? body : JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

describe("Cloudflare API transport", () => {
	it("returns the result and sends the token as a bearer header", async () => {
		let seen: { url: string; auth: string | null } | null = null;
		cloudflareApiTransport.fetch = async (input, init) => {
			seen = { url: String(input), auth: new Headers(init?.headers).get("authorization") };
			return reply({ success: true, result: [{ id: "queue-1" }] });
		};
		const result = await cloudflareRequest<{ id: string }[]>("secret-token", "/accounts/acct/queues");
		expect(result).toEqual([{ id: "queue-1" }]);
		expect(seen).toEqual({
			url: "https://api.cloudflare.com/client/v4/accounts/acct/queues",
			auth: "Bearer secret-token",
		});
	});

	it("throws a typed error for a refused answer and never prints the token", async () => {
		cloudflareApiTransport.fetch = async () =>
			reply({ success: false, errors: [{ code: 10000, message: "Authentication error" }] }, 401);
		const error = await cloudflareRequest("secret-token", "/accounts/acct/queues").catch((err: unknown) => err);
		expect(error).toBeInstanceOf(CloudflareApiError);
		expect(error).toMatchObject({ status: 401, codes: [10000] });
		expect((error as Error).message).toBe("Authentication error");
		expect((error as Error).message).not.toContain("secret-token");
	});

	it("throws when a 200 answer reports success false", async () => {
		cloudflareApiTransport.fetch = async () => reply({ success: false, errors: [{ message: "No zone found" }] });
		await expect(cloudflareRequest("token", "/zones")).rejects.toThrow("No zone found");
	});

	it("throws a clear error when the answer is not JSON", async () => {
		cloudflareApiTransport.fetch = async () => new Response("bad gateway", { status: 502 });
		await expect(cloudflareRequest("token", "/zones")).rejects.toThrow(/Cloudflare API answered 502/);
	});

	it("lists every page until a short page and keeps an existing query", async () => {
		const pages: string[] = [];
		cloudflareApiTransport.fetch = async (input) => {
			const url = new URL(String(input));
			pages.push(
				`${url.searchParams.get("page")}:${url.searchParams.get("per_page")}:${url.searchParams.get("name")}`,
			);
			const page = Number(url.searchParams.get("page"));
			const count = page === 1 ? 50 : page === 2 ? 3 : 0;
			return reply({
				success: true,
				result: Array.from({ length: count }, (_, index) => ({ id: `${page}-${index}` })),
			});
		};
		const result = await cloudflareList<{ id: string }>("token", "/zones?name=example.test");
		expect(result).toHaveLength(53);
		expect(pages).toEqual(["1:50:example.test", "2:50:example.test"]);
	});

	it("stops at the page bound", async () => {
		let calls = 0;
		cloudflareApiTransport.fetch = async () => {
			calls++;
			return reply({
				success: true,
				result: Array.from({ length: 50 }, (_, index) => ({ id: `${calls}-${index}` })),
			});
		};
		const result = await cloudflareList("token", "/zones", 2);
		expect(result).toHaveLength(100);
		expect(calls).toBe(2);
	});
});
