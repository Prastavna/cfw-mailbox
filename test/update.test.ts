import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CreateApiTokenResponse, UpdateInfo } from "../shared/api";
import { APP_VERSION } from "../shared/version";
import { parseAtom, releaseTransport } from "../workers/lib/releases";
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

const REPOSITORY = "1441653896";

function escapeXml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function feed({
	tag = `v${NEXT}`,
	updated = "2026-11-30T10:00:00Z",
	body = "A new thing.",
	href = `https://github.com/Prastavna/cfw-mailbox/releases/tag/${tag}`,
}: { tag?: string; updated?: string; body?: string; href?: string } = {}) {
	return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
	<title>Release notes from cfw-mailbox</title>
	<entry>
		<id>tag:github.com,2008:Repository/${REPOSITORY}/${tag}</id>
		<updated>${updated}</updated>
		<link rel="alternate" type="text/html" href="${escapeXml(href)}"/>
		<title>${escapeXml(tag)}</title>
		<content type="html">${escapeXml(`<p>${body}</p>`)}</content>
	</entry>
</feed>`;
}

/** A feed with several entries, newest first as GitHub publishes it. */
function multiFeed(tags: string[]): string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
	<title>Release notes from cfw-mailbox</title>
	${tags
		.map(
			(tag) => `<entry>
		<id>tag:github.com,2008:Repository/${REPOSITORY}/${tag}</id>
		<updated>2026-11-30T10:00:00Z</updated>
		<link rel="alternate" type="text/html" href="https://github.com/Prastavna/cfw-mailbox/releases/tag/${tag}"/>
		<title>${tag}</title>
		<content type="html">&lt;p&gt;${tag}&lt;/p&gt;</content>
	</entry>`,
		)
		.join("\n")}
</feed>`;
}

beforeEach(async () => {
	calls = [];
	releaseTransport.send = async (url) => {
		calls.push(url);
		return new Response(feed(), { status: 200, headers: { "content-type": "application/atom+xml" } });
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
			new Response(feed({ body: "Fixes a header parse.\n\n<!-- cfw-mailbox:security -->" }));
		const info = await update();
		expect(info).toMatchObject({ available: true, advisory: true });
	});

	it("reads the advisory marker from the anchor GitHub leaves in the feed", async () => {
		releaseTransport.send = async () =>
			new Response(feed({ body: '<a name="user-content-cfw-mailbox:security"></a>\n\nFixes a header parse.' }));
		const info = await update();
		expect(info).toMatchObject({ available: true, advisory: true });
	});

	it("stays quiet when the running build is the latest", async () => {
		releaseTransport.send = async () => new Response(feed({ tag: `v${APP_VERSION}` }));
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
		releaseTransport.send = async () => new Response(feed({ tag: "nightly" }));
		expect(await update()).toMatchObject({ latest: null, available: false, ok: false });
	});

	it("asks GitHub once, not on every page load", async () => {
		await update();
		await update();
		expect(calls).toHaveLength(1);
	});

	it("treats an empty feed as checked, not broken", async () => {
		releaseTransport.send = async () => new Response(`<feed xmlns="http://www.w3.org/2005/Atom"></feed>`);
		const info = await update();
		expect(info).toMatchObject({ ok: true, latest: null, available: false });
		expect(info.error).toBeUndefined();
	});

	it("treats a missing feed as checked, not broken", async () => {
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

describe("parseAtom", () => {
	it("normalizes a release", () => {
		expect(parseAtom(feed())).toEqual({
			version: NEXT,
			url: `https://github.com/Prastavna/cfw-mailbox/releases/tag/v${NEXT}`,
			publishedAt: Date.parse("2026-11-30T10:00:00Z"),
			notes: "A new thing.",
			advisory: false,
		});
	});

	it("reads the notes as plain text", () => {
		expect(parseAtom(feed({ body: "Fix <b>bold</b> & lists" }))?.notes).toBe("Fix bold & lists");
	});

	it("never leaves markup behind, however the notes are nested or encoded", () => {
		expect(parseAtom(feed({ body: "<scr<script>ipt>alert(1)</script>" }))?.notes).not.toContain("<");
		expect(parseAtom(feed({ body: "<script>alert(1)</script>ok" }))?.notes).toBe("ok");
		expect(parseAtom(feed({ body: "<style>body{}</style>ok" }))?.notes).toBe("ok");
	});

	it("drops a link that does not point at this repository's releases", () => {
		expect(parseAtom(feed({ href: "https://example.test/phish" }))?.url).toBeNull();
	});

	it("returns null for anything that is not a release", () => {
		expect(parseAtom("not xml")).toBeNull();
		expect(parseAtom(`<feed xmlns="http://www.w3.org/2005/Atom"></feed>`)).toBeNull();
		expect(parseAtom(feed({ tag: "v1.0" }))).toBeNull();
	});

	it("skips a prerelease and returns the newest final release", () => {
		expect(parseAtom(multiFeed(["v2.0.0-beta.1", "v1.5.0", "v1.4.0"]))?.version).toBe("1.5.0");
		expect(parseAtom(multiFeed(["v2.0.0-beta.1", "v2.0.0-rc.2"]))).toBeNull();
		expect(parseAtom(multiFeed(["v1.2.0", "v1.10.0", "v1.9.0"]))?.version).toBe("1.10.0");
	});
});
