import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CreateApiTokenResponse, UpdateInfo } from "../shared/api";
import { APP_VERSION } from "../shared/version";
import { parseRelease, releaseTransport } from "../workers/lib/releases";
import { getRegistry } from "../workers/registry/RegistryDO";
import { makeMailbox } from "./helpers";

const BASE = "http://localhost";
const ADMIN = env.ADMIN_EMAILS.split(",")[0]!;

const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const post = (path: string, body: unknown) =>
	call(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const update = async (init?: RequestInit): Promise<UpdateInfo> => (await call("/api/admin/update", init)).json<UpdateInfo>();

const realSend = releaseTransport.send;
let calls: string[] = [];

/** One minor version above this build, so "newer" stays true after a version bump. */
const NEXT = (() => {
	const [major, minor] = APP_VERSION.split(".");
	return `${major}.${Number(minor) + 1}.0`;
})();

function release(overrides: Record<string, unknown> = {}) {
	return {
		tag_name: `v${NEXT}`,
		html_url: `https://github.com/Prastavna/cfw-mailbox/releases/tag/v${NEXT}`,
		published_at: "2026-11-30T10:00:00Z",
		body: "A new thing.",
		...overrides,
	};
}

beforeEach(async () => {
	calls = [];
	releaseTransport.send = async (url) => {
		calls.push(url);
		return new Response(JSON.stringify(release()), { status: 200, headers: { "content-type": "application/json" } });
	};
	// Forget the previous check so each test starts cold.
	await getRegistry(env).saveUpdateCache("", 0);
	await getRegistry(env).setFlag(ADMIN, "update_seen", "");
});

afterEach(() => {
	releaseTransport.send = realSend;
});

describe("update check", () => {
	it("reports a newer release", async () => {
		const info = await update();
		expect(info).toMatchObject({ current: APP_VERSION, latest: NEXT, available: true, advisory: false, ok: true });
		expect(info.releaseUrl).toContain(`/releases/tag/v${NEXT}`);
		expect(info.notes).toBe("A new thing.");
		expect(info.checkedAt).toBeGreaterThan(0);
	});

	it("says a release is an advisory when it is marked", async () => {
		releaseTransport.send = async () =>
			new Response(JSON.stringify(release({ body: "Fixes a header parse.\n\n<!-- cfw-mailbox:security -->" })));
		const info = await update();
		expect(info).toMatchObject({ available: true, advisory: true });
	});

	it("stays quiet when the running build is the latest", async () => {
		releaseTransport.send = async () => new Response(JSON.stringify(release({ tag_name: `v${APP_VERSION}` })));
		expect(await update()).toMatchObject({ latest: APP_VERSION, available: false, ok: true });
	});

	it("reports a failure without a scary message", async () => {
		releaseTransport.send = async () => {
			throw new Error("offline");
		};
		const info = await update();
		expect(info).toMatchObject({ latest: null, available: false, ok: false, error: "Couldn't reach GitHub" });
		expect(info.current).toBe(APP_VERSION);
	});

	it("rejects a tag that is not a version", async () => {
		releaseTransport.send = async () => new Response(JSON.stringify(release({ tag_name: "nightly" })));
		expect(await update()).toMatchObject({ latest: null, available: false, ok: false });
	});

	it("asks GitHub once, not on every page load", async () => {
		await update();
		await update();
		expect(calls).toHaveLength(1);
	});

	it("treats a repository with no releases as checked, not broken", async () => {
		releaseTransport.send = async () => new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
		const info = await update();
		expect(info).toMatchObject({ ok: true, latest: null, available: false });
		expect(info.error).toBeUndefined();
	});

	it("asks GitHub again when told to check fresh", async () => {
		await update();
		await call("/api/admin/update?fresh=1");
		expect(calls).toHaveLength(2);
	});

	it("remembers which release a person has opened Advanced for", async () => {
		expect((await update()).seen).toBe("");
		const res = await post("/api/admin/update/seen", { version: NEXT });
		expect(res.status).toBe(204);
		expect((await update()).seen).toBe(NEXT);
	});

	it("is for administrators only", async () => {
		const box = await makeMailbox();
		await getRegistry(env).setMember(box.id, "someone@example.test", "viewer");
		const created = await post("/api/tokens", {
			name: "reader",
			email: "someone@example.test",
			scopes: ["mail:read"],
			mailboxIds: [box.id],
		});
		expect(created.status).toBe(201);
		const { token } = await created.json<CreateApiTokenResponse>();
		const res = await call("/api/admin/update", { headers: { authorization: `Bearer ${token}` } });
		expect(res.status).toBe(403);
	});
});

describe("parseRelease", () => {
	it("normalizes a release", () => {
		expect(parseRelease(JSON.stringify(release()))).toEqual({
			version: NEXT,
			url: `https://github.com/Prastavna/cfw-mailbox/releases/tag/v${NEXT}`,
			publishedAt: Date.parse("2026-11-30T10:00:00Z"),
			notes: "A new thing.",
			advisory: false,
		});
	});

	it("drops a link that does not point at this repository's releases", () => {
		const parsed = parseRelease(JSON.stringify(release({ html_url: "https://example.test/phish" })));
		expect(parsed?.url).toBeNull();
	});

	it("returns null for anything that is not a release", () => {
		expect(parseRelease("not json")).toBeNull();
		expect(parseRelease("[]")).toBeNull();
		expect(parseRelease(JSON.stringify({ tag_name: "v1.0" }))).toBeNull();
	});
});
