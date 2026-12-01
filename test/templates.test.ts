import { exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { type TemplatesSettings, TEMPLATE_LIMITS } from "../shared/extensions";
import { fillTemplate, templateValues } from "../shared/templates";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const settings = (body: unknown) =>
	call("/api/extensions/templates", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({
		status: r.status,
		body: (await r.json()) as TemplatesSettings,
	}));

const template = (over: Partial<TemplatesSettings["templates"][number]> = {}) => ({
	id: crypto.randomUUID(),
	name: "Meeting follow-up",
	subject: "Thanks for your time",
	html: "<p>Hi {{first}},</p><p>Thanks again.</p>",
	updatedAt: Date.now(),
	...over,
});

beforeEach(async () => {
	await settings({ enabled: false, templates: [] });
});

describe("template placeholders", () => {
	it("fills the recipient's details and leaves unknown placeholders alone", () => {
		const values = templateValues({ name: "Ann Lee", address: "ann@example.test" }, null);
		expect(fillTemplate("<p>Hi {{ name }}, about {{company}}</p><p>{{unknown}}</p>", values)).toBe(
			"<p>Hi Ann Lee, about </p><p>{{unknown}}</p>",
		);
	});

	it("uses the address book for the name and company", () => {
		const values = templateValues({ name: "", address: "ann@example.test" }, { name: "Ann Lee", company: "Lee & Co" });
		expect(values).toEqual({ name: "Ann Lee", first: "Ann", email: "ann@example.test", company: "Lee & Co" });
	});

	it("falls back to the part before the @ and escapes what it inserts", () => {
		const values = templateValues({ name: "", address: "jane.doe@example.test" }, null);
		expect(values.name).toBe("jane.doe");
		expect(fillTemplate("{{name}}", templateValues({ name: "<Ann>", address: "a@b.test" }, null))).toBe("&lt;Ann&gt;");
	});
});

describe("the templates extension", () => {
	it("saves templates and keeps them when the extension is turned off", async () => {
		const first = await settings({ enabled: true, templates: [template()] });
		expect(first.status).toBe(200);
		expect(first.body.enabled).toBe(true);
		expect(first.body.templates).toHaveLength(1);

		const off = await settings({ enabled: false });
		expect(off.body.enabled).toBe(false);
		expect(off.body.templates).toHaveLength(1);

		const read = (await (await call("/api/extensions/templates")).json()) as TemplatesSettings;
		expect(read.templates[0]?.name).toBe("Meeting follow-up");
	});

	it("rejects a template without a name", async () => {
		const res = await settings({ templates: [template({ name: "  " })] });
		expect(res.status).toBe(400);
	});

	it("caps how many templates one user can keep", async () => {
		const many = Array.from({ length: TEMPLATE_LIMITS.templates + 1 }, () => template());
		const res = await settings({ templates: many });
		expect(res.status).toBe(400);
	});
});
