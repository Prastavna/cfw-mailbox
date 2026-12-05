import { env, exports } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Alias, Domain, DraftDetail, Mailbox, MailboxSettings, Me, ThreadDetail, ThreadPage } from "../shared/api";
import { handleInbound } from "../workers/email/inbound";
import { transport } from "../workers/email/outbound";
import { getMailbox } from "../workers/mailbox/MailboxDO";
import { getRegistry } from "../workers/registry/RegistryDO";
import { eml, inbound, makeMailbox } from "./helpers";

const BASE = "http://localhost";
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init));
const send = (path: string, body: unknown, method = "POST") =>
	call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(path: string) => (await call(path)).json<T>();

/** A second mailbox on the same domain as `mb`. */
async function sibling(mb: Mailbox): Promise<Mailbox> {
	const result = await getRegistry(env).createMailbox({
		address: `other-${crypto.randomUUID().slice(0, 6)}@${mb.domain}`,
		displayName: "Other",
	});
	if (!result.ok) throw new Error(result.message);
	return result.value;
}

async function deliver(to: string, options: Omit<Parameters<typeof eml>[0], "to"> = {}) {
	const { message, rejected } = inbound(eml({ to, ...options }), to);
	await handleInbound(message, env);
	return rejected;
}

const threads = (mb: Mailbox, label = "INBOX") => get<ThreadPage>(`/api/mailboxes/${mb.id}/threads?label=${label}`);
const thread = (mb: Mailbox, id: string) => get<ThreadDetail>(`/api/mailboxes/${mb.id}/threads/${id}`);

/** Everything handed to Email Service during a test. */
let outbox: EmailMessageBuilder[] = [];
const realSend = transport.send;

beforeEach(() => {
	outbox = [];
	transport.send = async (_env, message) => {
		outbox.push(message);
		return { messageId: `<sent-${outbox.length}@cfw.test>` };
	};
});
afterEach(() => {
	transport.send = realSend;
});

describe("recipient routing", () => {
	it("resolves exact mailboxes before aliases and catch-alls", async () => {
		const mailbox = await makeMailbox();
		const other = await sibling(mailbox);
		const registry = getRegistry(env);
		const alias = `alias-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`;
		expect((await registry.createAlias(alias, mailbox.id)).ok).toBe(true);
		expect((await registry.setCatchAll(mailbox.domain, other.id)).ok).toBe(true);

		const exact = await registry.resolveRecipient(mailbox.address.toUpperCase());
		expect(exact).toMatchObject({ via: "mailbox", deliveredTo: mailbox.address });
		expect(exact!.mailbox.id).toBe(mailbox.id);

		const viaAlias = await registry.resolveRecipient(alias);
		expect(viaAlias).toMatchObject({ via: "alias", deliveredTo: alias });
		expect(viaAlias!.mailbox.id).toBe(mailbox.id);

		const viaCatchAll = await registry.resolveRecipient(`whoever@${mailbox.domain}`);
		expect(viaCatchAll).toMatchObject({ via: "catchall", deliveredTo: `whoever@${mailbox.domain}` });
		expect(viaCatchAll!.mailbox.id).toBe(other.id);
	});

	it("still resolves a plus-tagged address, with and without an alias", async () => {
		const mailbox = await makeMailbox();
		const registry = getRegistry(env);
		const [local] = mailbox.address.split("@");
		const alias = `team-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`;
		await registry.createAlias(alias, mailbox.id);

		expect(await registry.resolveRecipient(`${local}+tag@${mailbox.domain}`)).toMatchObject({
			via: "mailbox",
			deliveredTo: mailbox.address,
		});
		expect(await registry.resolveRecipient(`${alias.split("@")[0]}+tag@${mailbox.domain}`)).toMatchObject({
			via: "alias",
			deliveredTo: alias,
		});
	});

	it("rejects an unknown address when the domain has no catch-all", async () => {
		const mailbox = await makeMailbox();
		const rejected = await deliver(`nobody@${mailbox.domain}`);
		expect(rejected).toEqual(["Unknown recipient"]);
		expect((await threads(mailbox)).threads).toHaveLength(0);
	});

	it("delivers an alias on another served domain and records where it went", async () => {
		const mailbox = await makeMailbox();
		const registry = getRegistry(env);
		const domain = `alt-${crypto.randomUUID().slice(0, 8)}.test`;
		expect((await registry.addDomain(domain)).ok).toBe(true);
		const alias = `team@${domain}`;
		expect((await registry.createAlias(alias, mailbox.id)).ok).toBe(true);

		expect(await deliver(alias, { messageId: "alias@sender.test", subject: "To the alias", text: "Hello" })).toEqual([]);

		const [summary] = (await threads(mailbox)).threads;
		const detail = await thread(mailbox, summary!.id);
		expect(detail.messages[0]).toMatchObject({ messageId: "alias@sender.test", deliveredTo: alias });
	});

	it("threads catch-all mail and runs filters on it", async () => {
		const mailbox = await makeMailbox();
		const registry = getRegistry(env);
		expect((await registry.setCatchAll(mailbox.domain, mailbox.id)).ok).toBe(true);
		const label = await (
			await send(`/api/mailboxes/${mailbox.id}/labels`, { name: "Catch-all", color: null })
		).json<{ id: string }>();
		const filter = await send(`/api/mailboxes/${mailbox.id}/filters`, {
			query: "subject:catchall",
			actions: { star: true, labelId: label.id },
		});
		expect(filter.status).toBe(201);

		await deliver(`first-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`, {
			messageId: "catchall-1@sender.test",
			subject: "Catchall one",
			text: "First",
		});
		await deliver(`second-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`, {
			messageId: "catchall-2@sender.test",
			inReplyTo: "catchall-1@sender.test",
			references: ["catchall-1@sender.test"],
			subject: "Re: Catchall one",
			text: "Second",
		});

		const [summary] = (await threads(mailbox)).threads;
		expect(summary).toMatchObject({ messageCount: 2, subject: "Catchall one" });
		expect(summary!.labelIds).toEqual(expect.arrayContaining(["INBOX", label.id]));
	});
});

describe("sending from an alias", () => {
	it("defaults a reply's From to the alias it was delivered to", async () => {
		const mailbox = await makeMailbox();
		const registry = getRegistry(env);
		const alias = `replies-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`;
		await registry.createAlias(alias, mailbox.id);
		await deliver(alias, { messageId: "reply-from@sender.test", subject: "Question", text: "Well?" });

		const [summary] = (await threads(mailbox)).threads;
		const detail = await thread(mailbox, summary!.id);
		const parent = detail.messages[0]!;
		expect(parent.deliveredTo).toBe(alias);

		const res = await send(`/api/mailboxes/${mailbox.id}/drafts`, {
			parent: { messageId: parent.id, kind: "reply" },
			to: [{ name: "Alice", address: "alice@sender.test" }],
			subject: "Re: Question",
			html: "<p>Answer</p>",
		});
		expect(res.status).toBe(201);
		expect((await res.json<DraftDetail>()).from).toBe(alias);
	});

	it("refuses a From the mailbox does not own", async () => {
		const mailbox = await makeMailbox();
		const res = await send(`/api/mailboxes/${mailbox.id}/drafts`, {
			from: "someone@elsewhere.test",
			to: [{ name: "", address: "bob@else.test" }],
			subject: "Nope",
			html: "",
		});
		expect(res.status).toBe(400);

		const draft = await (
			await send(`/api/mailboxes/${mailbox.id}/drafts`, {
				from: mailbox.address,
				to: [{ name: "", address: "bob@else.test" }],
				subject: "Fine",
				html: "",
			})
		).json<DraftDetail>();
		const update = await send(
			`/api/mailboxes/${mailbox.id}/drafts/${draft.id}`,
			{ to: draft.to, cc: [], bcc: [], subject: "Fine", html: "", from: "someone@elsewhere.test" },
			"PUT",
		);
		expect(update.status).toBe(400);

		// A draft saved from an alias whose alias is later removed can't be sent.
		const alias = `gone-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`;
		await getRegistry(env).createAlias(alias, mailbox.id);
		const fromAlias = await (
			await send(`/api/mailboxes/${mailbox.id}/drafts`, {
				from: alias,
				to: [{ name: "", address: "bob@else.test" }],
				subject: "Soon gone",
				html: "",
			})
		).json<DraftDetail>();
		await getRegistry(env).deleteAlias(alias);
		expect((await send(`/api/mailboxes/${mailbox.id}/drafts/${fromAlias.id}/send`, {})).status).toBe(400);
	});

	it("does not deliver a queued message from an alias that moved away", async () => {
		const mailbox = await makeMailbox();
		const other = await sibling(mailbox);
		const registry = getRegistry(env);
		const alias = `moving-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`;
		await registry.createAlias(alias, mailbox.id);
		await send(`/api/mailboxes/${mailbox.id}/settings`, { undoSendSeconds: 30 }, "PATCH");

		const draft = await (
			await send(`/api/mailboxes/${mailbox.id}/drafts`, {
				from: alias,
				to: [{ name: "Bob", address: "bob@else.test" }],
				subject: "Queued from a moving alias",
				html: "<p>Hi</p>",
			})
		).json<DraftDetail>();
		expect((await send(`/api/mailboxes/${mailbox.id}/drafts/${draft.id}/send`, {})).status).toBe(200);

		// The alias is deleted and re-created on another mailbox before delivery.
		expect((await call(`/api/admin/aliases/${encodeURIComponent(alias)}`, { method: "DELETE" })).status).toBe(204);
		expect((await registry.createAlias(alias, other.id)).ok).toBe(true);

		// Jump past the undo-send window, then run the alarm that attempts delivery.
		await runInDurableObject(getMailbox(env, mailbox.id), (_instance, state) => {
			state.storage.sql.exec("UPDATE messages SET send_at = ? WHERE id = ?", Date.now() - 1000, draft.id);
		});
		await runDurableObjectAlarm(getMailbox(env, mailbox.id));
		expect(outbox).toHaveLength(0);
		const parked = await get<DraftDetail>(`/api/mailboxes/${mailbox.id}/drafts/${draft.id}`);
		expect(parked.sendError).toMatch(/no longer one of this mailbox's addresses/);
	});

	it("sends from its alias with the mailbox's display name", async () => {
		const mailbox = await makeMailbox();
		const registry = getRegistry(env);
		const alias = `billing-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`;
		await registry.createAlias(alias, mailbox.id);
		await send(`/api/mailboxes/${mailbox.id}/settings`, { undoSendSeconds: 0 }, "PATCH");

		const draft = await (
			await send(`/api/mailboxes/${mailbox.id}/drafts`, {
				from: alias,
				to: [{ name: "Bob", address: "bob@else.test" }],
				subject: "From the alias",
				html: "<p>Hi</p>",
			})
		).json<DraftDetail>();
		expect(draft.from).toBe(alias);
		expect((await send(`/api/mailboxes/${mailbox.id}/drafts/${draft.id}/send`, {})).status).toBe(200);

		expect(outbox).toHaveLength(1);
		expect(outbox[0]!.from).toEqual({ name: mailbox.displayName, email: alias });
	});

	it("uses an alias's own display name, and falls back when it has none", async () => {
		const mailbox = await makeMailbox();
		const registry = getRegistry(env);
		const alias = `billing-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`;
		const created = await registry.createAlias(alias, mailbox.id, "Billing Team");
		if (!created.ok) throw new Error(created.message);
		const named = created.value;
		expect(named.displayName).toBe("Billing Team");
		await send(`/api/mailboxes/${mailbox.id}/settings`, { undoSendSeconds: 0 }, "PATCH");

		const me = await get<Me>("/api/me");
		expect(me.mailboxes.find((m) => m.id === mailbox.id)?.aliasNames?.[alias]).toBe("Billing Team");

		const draft = await (
			await send(`/api/mailboxes/${mailbox.id}/drafts`, {
				from: alias,
				to: [{ name: "Bob", address: "bob@else.test" }],
				subject: "Named alias",
				html: "<p>Hi</p>",
			})
		).json<DraftDetail>();
		expect((await send(`/api/mailboxes/${mailbox.id}/drafts/${draft.id}/send`, {})).status).toBe(200);
		expect(outbox[0]!.from).toEqual({ name: "Billing Team", email: alias });

		// The admin can rename it; a draft saved under the old name sends with the new one.
		const saved = await (
			await send(`/api/mailboxes/${mailbox.id}/drafts`, {
				from: alias,
				to: [{ name: "Bob", address: "bob@else.test" }],
				subject: "Saved before the rename",
				html: "<p>Hi</p>",
			})
		).json<DraftDetail>();
		expect((await send(`/api/admin/aliases/${encodeURIComponent(alias)}`, { displayName: "Accounts" }, "PATCH")).status).toBe(200);
		expect((await send(`/api/mailboxes/${mailbox.id}/drafts/${saved.id}/send`, {})).status).toBe(200);
		expect(outbox[1]!.from).toEqual({ name: "Accounts", email: alias });
	});

	it("starts new mail from the chosen alias and sends its Reply-To", async () => {
		const mailbox = await makeMailbox();
		const registry = getRegistry(env);
		const alias = `billing-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`;
		await registry.createAlias(alias, mailbox.id, "Billing Team");
		const saved = await send(
			`/api/mailboxes/${mailbox.id}/settings`,
			{
				undoSendSeconds: 0,
				defaultFrom: alias,
				aliasIdentities: { [alias]: { replyTo: "accounts@else.test" } },
			},
			"PATCH",
		);
		expect(saved.status).toBe(200);
		const settings = await saved.json<MailboxSettings>();
		expect(settings.defaultFrom).toBe(alias);
		expect(settings.aliasIdentities[alias]).toEqual({ replyTo: "accounts@else.test" });

		// No `from` is sent: the server follows the mailbox's default identity.
		const draft = await (
			await send(`/api/mailboxes/${mailbox.id}/drafts`, {
				to: [{ name: "Bob", address: "bob@else.test" }],
				subject: "Default identity",
				html: "<p>Hi</p>",
			})
		).json<DraftDetail>();
		expect(draft.from).toBe(alias);
		expect((await send(`/api/mailboxes/${mailbox.id}/drafts/${draft.id}/send`, {})).status).toBe(200);
		expect(outbox[0]!.replyTo).toBe("accounts@else.test");

		// The Sent copy keeps the Reply-To, so the reader's header shows it.
		const sent = await get<ThreadDetail>(`/api/mailboxes/${mailbox.id}/threads/${draft.threadId}`);
		expect(sent.messages.at(-1)?.replyTo).toEqual([{ name: "", address: "accounts@else.test" }]);
	});

	it("refuses an identity or a default From for an address it does not own", async () => {
		const mailbox = await makeMailbox();
		const alias = `owned-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`;
		await getRegistry(env).createAlias(alias, mailbox.id);

		const unknown = await send(
			`/api/mailboxes/${mailbox.id}/settings`,
			{ aliasIdentities: { "other@else.test": { replyTo: null } } },
			"PATCH",
		);
		expect(unknown.status).toBe(400);
		expect((await send(`/api/mailboxes/${mailbox.id}/settings`, { defaultFrom: "other@else.test" }, "PATCH")).status).toBe(400);
		expect(
			(await send(`/api/mailboxes/${mailbox.id}/settings`, { aliasIdentities: { [alias]: { replyTo: "not-an-address" } } }, "PATCH")).status,
		).toBe(400);
	});

	it("forgets an alias's identity when the alias is removed", async () => {
		const mailbox = await makeMailbox();
		const alias = `temporary-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`;
		await getRegistry(env).createAlias(alias, mailbox.id);
		expect(
			(
				await send(
					`/api/mailboxes/${mailbox.id}/settings`,
					{ aliasIdentities: { [alias]: { signature: "Old", replyTo: "old@else.test" } }, defaultFrom: alias },
					"PATCH",
				)
			).status,
		).toBe(200);

		expect((await call(`/api/admin/aliases/${encodeURIComponent(alias)}`, { method: "DELETE" })).status).toBe(204);
		const settings = await get<MailboxSettings>(`/api/mailboxes/${mailbox.id}/settings`);
		expect(settings.aliasIdentities).toEqual({});
		expect(settings.defaultFrom).toBeNull();
	});
});

describe("admin: aliases and catch-all", () => {
	it("validates aliases against mailboxes, aliases and served domains", async () => {
		const mailbox = await makeMailbox();
		const other = await sibling(mailbox);
		const registry = getRegistry(env);

		// An alias may not take a mailbox's address.
		expect((await send("/api/admin/aliases", { address: other.address, mailboxId: mailbox.id })).status).toBe(409);
		// A mailbox may not take an alias's address.
		const alias = `taken-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`;
		expect((await send("/api/admin/aliases", { address: alias, mailboxId: mailbox.id })).status).toBe(201);
		expect((await send("/api/admin/aliases", { address: alias, mailboxId: other.id })).status).toBe(409);
		const clash = await send("/api/admin/mailboxes", { address: alias, displayName: "Clash" });
		expect(clash.status).toBe(409);

		// The address must be on a domain this deployment serves.
		const unserved = await send("/api/admin/aliases", { address: "x@unserved.test", mailboxId: mailbox.id });
		expect(unserved.status).toBe(400);

		const aliases = await get<Alias[]>(`/api/admin/aliases?mailboxId=${mailbox.id}`);
		expect(aliases).toEqual([{ address: alias, mailboxId: mailbox.id, displayName: "" }]);
		expect((await registry.listAliases(other.id)).length).toBe(0);
	});

	it("only accepts a catch-all that is a mailbox on that domain", async () => {
		const mailbox = await makeMailbox();
		const other = await sibling(mailbox);
		const elsewhere = await makeMailbox();
		const domains = await get<Domain[]>("/api/admin/domains");

		// Another domain's mailbox is refused.
		expect((await send(`/api/admin/domains/${mailbox.domain}/catch-all`, { mailboxId: elsewhere.id }, "PUT")).status).toBe(400);

		const res = await send(`/api/admin/domains/${mailbox.domain}/catch-all`, { mailboxId: other.id }, "PUT");
		expect(res.status).toBe(200);
		expect((await res.json<Domain>()).catchAllMailboxId).toBe(other.id);
		const listed = (await get<Domain[]>("/api/admin/domains")).find((d) => d.domain === mailbox.domain);
		expect(listed?.catchAllMailboxId).toBe(other.id);

		const cleared = await send(`/api/admin/domains/${mailbox.domain}/catch-all`, { mailboxId: null }, "PUT");
		expect((await cleared.json<Domain>()).catchAllMailboxId).toBeNull();
		expect(domains.some((d) => d.domain === mailbox.domain)).toBe(true);
	});

	it("removes a mailbox's aliases and clears a catch-all pointing at it", async () => {
		const mailbox = await makeMailbox();
		const other = await sibling(mailbox);
		const registry = getRegistry(env);
		const alias = `old-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`;
		expect((await registry.createAlias(alias, mailbox.id)).ok).toBe(true);
		expect((await registry.setCatchAll(mailbox.domain, mailbox.id)).ok).toBe(true);

		expect((await call(`/api/admin/mailboxes/${mailbox.id}`, { method: "DELETE" })).status).toBe(204);

		expect(await registry.listAliases(mailbox.id)).toEqual([]);
		const domain = (await registry.listDomains()).find((d) => d.domain === other.domain);
		expect(domain?.catchAllMailboxId).toBeNull();
		// The other mailbox on the domain is untouched.
		expect((await registry.getMailbox(other.id))?.address).toBe(other.address);
	});
});

describe("the signed-in user", () => {
	it("sees each mailbox's aliases, sorted", async () => {
		const mailbox = await makeMailbox();
		const registry = getRegistry(env);
		const later = `zz-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`;
		const earlier = `aa-${crypto.randomUUID().slice(0, 6)}@${mailbox.domain}`;
		await registry.createAlias(later, mailbox.id);
		await registry.createAlias(earlier, mailbox.id);

		const me = await get<Me>("/api/me");
		const listed = me.mailboxes.find((m) => m.id === mailbox.id);
		expect(listed?.aliases).toEqual([earlier, later]);
	});
});
