import { Hono } from "hono";
import { z } from "zod";
import { type MessageTemplate, TEMPLATE_LIMITS, type TemplatesSettings, type TemplatesSettingsUpdate } from "../../shared/extensions";
import { type AppEnv, parseBody } from "../../workers/api/common";
import { HttpError } from "../../workers/lib/http";
import { getRegistry } from "../../workers/registry/RegistryDO";

const TemplateBody = z.object({
	id: z.string().min(1).max(64),
	name: z.string().trim().min(1, "Give the template a name").max(TEMPLATE_LIMITS.name, `A name is at most ${TEMPLATE_LIMITS.name} characters`),
	subject: z.string().max(TEMPLATE_LIMITS.subject).default(""),
	html: z.string().max(TEMPLATE_LIMITS.html, "That template is too long").default(""),
	updatedAt: z.number().int().nonnegative().optional(),
});

const SettingsBody = z.object({
	enabled: z.boolean().optional(),
	templates: z.array(TemplateBody).max(TEMPLATE_LIMITS.templates, `You can keep ${TEMPLATE_LIMITS.templates} templates`).optional(),
});

interface StoredTemplates {
	templates: MessageTemplate[];
}

/** Each user's own templates. They apply in every mailbox; turning the extension off keeps them. */
export async function getTemplatesSettings(env: Env, email: string): Promise<TemplatesSettings> {
	const row = await getRegistry(env).getUserExtension(email, "templates");
	if (!row) return { enabled: false, templates: [] };
	let stored: Partial<StoredTemplates> = {};
	try {
		stored = JSON.parse(row.settings) as Partial<StoredTemplates>;
	} catch {
		// A row written by an older version, or a corrupted one: start clean.
	}
	return { enabled: row.enabled, templates: stored.templates ?? [] };
}

export async function saveTemplatesSettings(env: Env, email: string, update: TemplatesSettingsUpdate): Promise<TemplatesSettings> {
	const current = await getTemplatesSettings(env, email);
	const templates = update.templates ?? current.templates;
	const settings = JSON.stringify({ templates } satisfies StoredTemplates);
	if (settings.length > TEMPLATE_LIMITS.bytes) throw new HttpError(413, "Your templates have outgrown their space. Remove one or shorten a message.");
	const enabled = update.enabled ?? current.enabled;
	await getRegistry(env).saveUserExtension(email, "templates", { enabled, settings, secret: null });
	return { enabled, templates };
}

export const templatesRoutes = new Hono<AppEnv>();

templatesRoutes.get("/", async (c) => c.json<TemplatesSettings>(await getTemplatesSettings(c.env, c.get("identity").email)));

templatesRoutes.put("/", async (c) => {
	const update = await parseBody(c.req.raw, SettingsBody);
	// Clients stamp a template when they change it; older clients get the current time.
	const templates = update.templates?.map((t) => ({ ...t, updatedAt: t.updatedAt ?? Date.now() }));
	return c.json<TemplatesSettings>(await saveTemplatesSettings(c.env, c.get("identity").email, { ...update, templates }));
});
