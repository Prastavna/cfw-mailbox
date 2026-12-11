import {
	IMPORT_LIMITS,
	type Alias,
	type ApiToken,
	type CreateImportRequest,
	type CreateImportResponse,
	type Domain,
	type EmailAddress,
	type ImportJob,
	type ImportKind,
	type Mailbox,
	type MailboxAccess,
	type MailboxRole,
	type Member,
	type Scope,
} from "../../shared/api";
import type {
	CreateWebhookRequest,
	CreateWebhookResponse,
	RotateWebhookSecretResponse,
	WebhookDelivery,
	WebhookDeliverySummary,
	WebhookEndpoint,
	WebhookTestResult,
} from "../../shared/webhooks";
import { AI_PROVIDERS, type AiSettings, type TrackingSettings } from "../../shared/extensions";
import { normalizeAddress } from "../../shared/address";
import { isSafeImportFilename } from "../../workers/mailbox/keys";
import { seedAttachmentFile } from "./files";
import { DEMO_DOMAINS, DEMO_USER, EXTRA_MEMBERS, LIVE_MAIL, type Person, SEED_MAILBOXES, type SeedMailbox } from "./seed";
import { DemoMailbox, HttpError, type StoredAttachment, type StoredMessage, uid } from "./store";

/** Everything the fake backend knows: the directory, each mailbox, and the user's AI settings. */
export class DemoWorld {
	readonly user = DEMO_USER;
	domains: Domain[] = [];
	mailboxes = new Map<string, { info: Mailbox; store: DemoMailbox }>();
	members: Member[] = [];
	/** Addresses that deliver to a mailbox without being one (admin: aliases). */
	aliases: Alias[] = [];
	ai: AiSettings = {
		enabled: true,
		provider: "workers-ai",
		model: AI_PROVIDERS["workers-ai"].defaultModel,
		baseUrl: null,
		hasKey: false,
		keyHint: null,
		canStoreKeys: true,
	};
	tracking: TrackingSettings = { enabled: false, trackByDefault: false, ready: false };
	/** API tokens live only in the demo: no secret is ever checked here. */
	tokens: ApiToken[] = [];
	/** Webhook endpoints and their simulated delivery log; nothing is ever POSTed. */
	webhooks: WebhookEndpoint[] = [];
	webhookDeliveries: WebhookDelivery[] = [];
	private webhookSecrets = new Map<string, string>();
	/** Import jobs live in memory; the demo adds invented messages instead of reading an upload. */
	importJobs = new Map<string, { job: ImportJob; mailboxId: string; timers: ReturnType<typeof setTimeout>[] }>();
	/** Threads that already got a simulated answer, so each conversation gets one. */
	private answered = new Set<string>();
	summaries = new Map<string, string>();

	constructor() {
		const created = Date.now() - 90 * 86_400_000;
		this.domains = DEMO_DOMAINS.map((domain) => ({ domain, createdAt: created, catchAllMailboxId: null }));
		for (const seed of SEED_MAILBOXES) this.seedMailbox(seed, created);
		for (const m of EXTRA_MEMBERS) this.members.push({ mailboxId: m.mailboxId, userEmail: m.email, role: m.role, createdAt: created });
		this.seedAliases();
		this.seedTokens(created);
		this.seedApprovals();
		this.seedWebhooks(created);
		setInterval(() => {
			for (const { store } of this.mailboxes.values()) store.tick();
		}, 10_000);
	}

	get isReady() {
		const p = AI_PROVIDERS[this.ai.provider];
		return !!this.ai.model && (!p.needsKey || this.ai.hasKey) && (!p.needsBaseUrl || !!this.ai.baseUrl);
	}

	// ---- Directory ------------------------------------------------------------

	accessible(): MailboxAccess[] {
		return [...this.mailboxes.values()]
			.map((m) => ({
				...m.info,
				role: "owner" as const,
				aliases: this.aliasesFor(m.info.id),
				aliasNames: this.aliasNamesFor(m.info.id),
			}))
			.sort((a, b) => a.domain.localeCompare(b.domain) || a.address.localeCompare(b.address));
	}

	private aliasesFor(mailboxId: string): string[] {
		return this.aliases
			.filter((a) => a.mailboxId === mailboxId)
			.map((a) => a.address)
			.sort();
	}

	private aliasNamesFor(mailboxId: string): Record<string, string> {
		const names: Record<string, string> = {};
		for (const alias of this.aliases) if (alias.mailboxId === mailboxId && alias.displayName) names[alias.address] = alias.displayName;
		return names;
	}

	mailbox(id: string): DemoMailbox {
		const m = this.mailboxes.get(id);
		if (!m) throw new HttpError(404, "Mailbox not found");
		return m.store;
	}

	addDomain(raw: string): Domain {
		const domain = raw.trim().toLowerCase();
		if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) throw new HttpError(400, "Invalid domain");
		if (this.domains.some((d) => d.domain === domain)) throw new HttpError(409, `Domain ${domain} already exists`);
		const d: Domain = { domain, createdAt: Date.now(), catchAllMailboxId: null };
		this.domains.push(d);
		this.domains.sort((a, b) => a.domain.localeCompare(b.domain));
		return d;
	}

	removeDomain(domain: string) {
		if ([...this.mailboxes.values()].some((m) => m.info.domain === domain)) throw new HttpError(409, `Domain ${domain} still has mailboxes`);
		if (this.aliases.some((a) => a.address.endsWith(`@${domain}`))) throw new HttpError(409, `Domain ${domain} still has aliases`);
		const before = this.domains.length;
		this.domains = this.domains.filter((d) => d.domain !== domain);
		if (before === this.domains.length) throw new HttpError(404, `Domain ${domain} not found`);
	}

	createMailbox(input: { address: string; displayName: string; ownerEmail?: string }): Mailbox {
		const address = input.address.trim().toLowerCase();
		const domain = address.split("@")[1] ?? "";
		if (!domain) throw new HttpError(400, "Invalid email address");
		if (!this.domains.some((d) => d.domain === domain)) throw new HttpError(400, `Add the domain ${domain} before creating mailboxes on it`);
		if (this.aliases.some((a) => a.address === address)) throw new HttpError(409, `${address} is an alias; remove the alias first`);
		if ([...this.mailboxes.values()].some((m) => m.info.address === address)) throw new HttpError(409, `Mailbox ${address} already exists`);
		const info: Mailbox = { id: `mbx-${uid().slice(0, 8)}`, address, domain, displayName: input.displayName.trim(), createdAt: Date.now(), aliases: [] };
		this.addStore(info);
		if (input.ownerEmail) this.setMember(info.id, input.ownerEmail, "owner");
		return info;
	}

	setMailboxDisplayName(id: string, rawName: string): Mailbox {
		const name = rawName.trim().slice(0, 100);
		if (!name) throw new HttpError(400, "Give the mailbox a display name");
		const entry = this.mailboxes.get(id);
		if (!entry) throw new HttpError(404, "Mailbox not found");
		entry.info = { ...entry.info, displayName: name };
		return entry.info;
	}

	deleteMailbox(id: string) {
		if (!this.mailboxes.delete(id)) throw new HttpError(404, "Mailbox not found");
		this.aliases = this.aliases.filter((a) => a.mailboxId !== id);
		for (const domain of this.domains) if (domain.catchAllMailboxId === id) domain.catchAllMailboxId = null;
		this.members = this.members.filter((m) => m.mailboxId !== id);
	}

	// ---- Aliases and catch-all -----------------------------------------------------

	listAliases(mailboxId?: string): Alias[] {
		return [...this.aliases]
			.filter((a) => !mailboxId || a.mailboxId === mailboxId)
			.sort((a, b) => a.address.localeCompare(b.address))
			.map((a) => ({ ...a }));
	}

	addAlias(raw: string, mailboxId: string, displayName = ""): Alias {
		const address = raw.trim().toLowerCase();
		const domain = address.split("@")[1] ?? "";
		if (!domain || !/^[^@\s]+@[^@\s]+$/.test(address)) throw new HttpError(400, "Invalid email address");
		if (!this.domains.some((d) => d.domain === domain)) throw new HttpError(400, `Add the domain ${domain} before creating aliases on it`);
		const mailbox = this.mailboxes.get(mailboxId);
		if (!mailbox) throw new HttpError(404, "Mailbox not found");
		if (this.aliases.some((a) => a.address === address)) throw new HttpError(409, `${address} is already an alias`);
		if ([...this.mailboxes.values()].some((m) => m.info.address === address)) throw new HttpError(409, `${address} already belongs to a mailbox`);
		const alias: Alias = { address, mailboxId, displayName: displayName.trim().slice(0, 100) };
		this.aliases.push(alias);
		mailbox.store.aliases = this.aliasesFor(mailboxId);
		mailbox.store.aliasNames = this.aliasNamesFor(mailboxId);
		return { ...alias };
	}

	setAliasDisplayName(raw: string, displayName: string): Alias {
		const address = raw.trim().toLowerCase();
		const alias = this.aliases.find((a) => a.address === address);
		if (!alias) throw new HttpError(404, "Alias not found");
		alias.displayName = displayName.trim().slice(0, 100);
		const mailbox = this.mailboxes.get(alias.mailboxId);
		if (mailbox) mailbox.store.aliasNames = this.aliasNamesFor(alias.mailboxId);
		return { ...alias };
	}

	deleteAlias(raw: string): void {
		const address = raw.trim().toLowerCase();
		const alias = this.aliases.find((a) => a.address === address);
		if (!alias) throw new HttpError(404, "Alias not found");
		this.aliases = this.aliases.filter((a) => a !== alias);
		const mailbox = this.mailboxes.get(alias.mailboxId);
		if (mailbox) {
			mailbox.store.aliases = this.aliasesFor(alias.mailboxId);
			mailbox.store.aliasNames = this.aliasNamesFor(alias.mailboxId);
			mailbox.store.forgetAlias(address);
		}
	}

	setCatchAll(rawDomain: string, mailboxId: string | null): Domain {
		const domain = this.domains.find((d) => d.domain === rawDomain.trim().toLowerCase());
		if (!domain) throw new HttpError(404, `Domain ${rawDomain} not found`);
		if (mailboxId !== null) {
			const mailbox = this.mailboxes.get(mailboxId);
			if (!mailbox) throw new HttpError(404, "Mailbox not found");
			if (mailbox.info.domain !== domain.domain) throw new HttpError(400, `The catch-all must be a mailbox on ${domain.domain}`);
		}
		domain.catchAllMailboxId = mailboxId;
		return domain;
	}

	listMembers(mailboxId: string): Member[] {
		return this.members.filter((m) => m.mailboxId === mailboxId).sort((a, b) => a.userEmail.localeCompare(b.userEmail));
	}

	setMember(mailboxId: string, email: string, role: MailboxRole): Member {
		this.mailbox(mailboxId);
		const userEmail = email.trim().toLowerCase();
		const existing = this.members.find((m) => m.mailboxId === mailboxId && m.userEmail === userEmail);
		if (role === "viewer") {
			this.mailbox(mailboxId).clearAssignments(userEmail);
			this.mailbox(mailboxId).clearFilterAssignments(userEmail);
		}
		if (existing) {
			existing.role = role;
			return existing;
		}
		const row = { mailboxId, userEmail, role, createdAt: Date.now() };
		this.members.push(row);
		return row;
	}

	removeMember(mailboxId: string, email: string) {
		const before = this.members.length;
		this.members = this.members.filter((m) => !(m.mailboxId === mailboxId && m.userEmail === email.toLowerCase()));
		if (before === this.members.length) throw new HttpError(404, "Member not found");
		this.mailbox(mailboxId).clearAssignments(email);
		this.mailbox(mailboxId).clearFilterAssignments(email);
	}

	// ---- API tokens ---------------------------------------------------------------

	listTokens(): ApiToken[] {
		return [...this.tokens].sort((a, b) => b.createdAt - a.createdAt);
	}

	createToken(input: {
		name: string;
		email: string;
		scopes: Scope[];
		mailboxIds?: string[];
		expiresInDays?: number;
	}): { token: string; tokenInfo: ApiToken } {
		const email = input.email.trim().toLowerCase();
		const isAdmin = email === this.user.email;
		if (!isAdmin && !this.members.some((m) => m.userEmail === email)) throw new HttpError(400, `${email} can't open any mailbox`);
		const mailboxIds = input.mailboxIds ?? [];
		for (const id of mailboxIds) if (!this.mailboxes.has(id)) throw new HttpError(400, `Mailbox ${id} not found`);
		const id = `tok-${uid().slice(0, 8)}`;
		const tokenInfo: ApiToken = {
			id,
			name: input.name,
			email,
			scopes: input.scopes,
			mailboxIds,
			createdBy: this.user.email,
			createdAt: Date.now(),
			expiresAt: input.expiresInDays ? Date.now() + input.expiresInDays * 86_400_000 : null,
			lastUsedAt: null,
			lastUsedIp: null,
			revokedAt: null,
		};
		this.tokens.push(tokenInfo);
		// Not a real credential: the demo never accepts it.
		return { token: `ttk_${id}_${uid().replace(/-/g, "")}`, tokenInfo };
	}

	revokeToken(id: string): void {
		const token = this.tokens.find((t) => t.id === id);
		if (!token || token.revokedAt !== null) throw new HttpError(404, "Token not found or already revoked");
		token.revokedAt = Date.now();
	}

	// ---- Webhooks -----------------------------------------------------------------

	private webhook(id: string): WebhookEndpoint {
		const endpoint = this.webhooks.find((w) => w.id === id);
		if (!endpoint) throw new HttpError(404, "Webhook not found");
		return endpoint;
	}

	private lastDeliveryFor(endpointId: string): WebhookDeliverySummary | null {
		const row = this.webhookDeliveries
			.filter((delivery) => delivery.endpointId === endpointId)
			.sort((a, b) => b.createdAt - a.createdAt)[0];
		if (!row) return null;
		return {
			id: row.id,
			eventId: row.eventId,
			type: row.type,
			status: row.status,
			attempts: row.attempts,
			responseStatus: row.responseStatus,
			updatedAt: row.updatedAt,
		};
	}

	listWebhooks(): WebhookEndpoint[] {
		return [...this.webhooks]
			.sort((a, b) => a.createdAt - b.createdAt)
			.map((endpoint) => ({ ...endpoint, lastDelivery: this.lastDeliveryFor(endpoint.id) }));
	}

	getWebhook(id: string): WebhookEndpoint {
		return { ...this.webhook(id), lastDelivery: this.lastDeliveryFor(id) };
	}

	createWebhook(input: CreateWebhookRequest): CreateWebhookResponse {
		const name = (input.name ?? "").trim();
		const url = (input.url ?? "").trim();
		if (!name) throw new HttpError(400, "Give the endpoint a name");
		if (!/^https:\/\/[^\s/]+\.[^\s]+/i.test(url)) throw new HttpError(400, "Webhook URLs must use https://");
		if (!input.events?.length) throw new HttpError(400, "Choose at least one event");
		const mailboxIds = [...new Set(input.mailboxIds ?? [])];
		for (const id of mailboxIds) if (!this.mailboxes.has(id)) throw new HttpError(400, `Mailbox ${id} not found`);
		const endpoint: WebhookEndpoint = {
			id: `wh-${uid().slice(0, 8)}`,
			name,
			url,
			events: [...new Set(input.events)],
			mailboxIds,
			enabled: input.enabled !== false,
			createdAt: Date.now(),
			createdBy: this.user.email,
			consecutiveFailures: 0,
			failingSince: null,
			disabledAt: null,
			lastDelivery: null,
		};
		this.webhooks.push(endpoint);
		// Not a real credential: the demo never signs anything.
		const secret = `whsec_demo_${uid().replace(/-/g, "")}`;
		this.webhookSecrets.set(endpoint.id, secret);
		return { endpoint: { ...endpoint }, secret };
	}

	updateWebhook(id: string, patch: Partial<CreateWebhookRequest>): WebhookEndpoint {
		const endpoint = this.webhook(id);
		if (patch.name !== undefined) endpoint.name = patch.name.trim();
		if (patch.url !== undefined) {
			if (!/^https:\/\/[^\s/]+\.[^\s]+/i.test(patch.url.trim())) throw new HttpError(400, "Webhook URLs must use https://");
			endpoint.url = patch.url.trim();
		}
		if (patch.events !== undefined) {
			if (!patch.events.length) throw new HttpError(400, "Choose at least one event");
			endpoint.events = [...new Set(patch.events)];
		}
		if (patch.mailboxIds !== undefined) {
			for (const id of patch.mailboxIds) if (!this.mailboxes.has(id)) throw new HttpError(400, `Mailbox ${id} not found`);
			endpoint.mailboxIds = [...new Set(patch.mailboxIds)];
		}
		if (patch.enabled !== undefined) {
			endpoint.enabled = patch.enabled;
			if (patch.enabled) {
				endpoint.consecutiveFailures = 0;
				endpoint.failingSince = null;
				endpoint.disabledAt = null;
			} else {
				endpoint.disabledAt = Date.now();
				for (const delivery of this.webhookDeliveries) {
					if (delivery.endpointId === id && delivery.status === "pending") {
						delivery.status = "failed";
						delivery.error = "The endpoint is disabled";
						delivery.nextAttemptAt = null;
					}
				}
			}
		}
		return { ...endpoint, lastDelivery: this.lastDeliveryFor(id) };
	}

	deleteWebhook(id: string): void {
		this.webhook(id);
		this.webhooks = this.webhooks.filter((endpoint) => endpoint.id !== id);
		this.webhookDeliveries = this.webhookDeliveries.filter((delivery) => delivery.endpointId !== id);
		this.webhookSecrets.delete(id);
	}

	rotateWebhookSecret(id: string): RotateWebhookSecretResponse {
		this.webhook(id);
		const secret = `whsec_demo_${uid().replace(/-/g, "")}`;
		this.webhookSecrets.set(id, secret);
		return { secret };
	}

	/** Simulates a delivery: the demo answers 200 without opening a connection. */
	testWebhook(id: string): WebhookTestResult {
		this.webhook(id);
		const now = Date.now();
		const delivery: WebhookDelivery = {
			id: `whd-${uid().slice(0, 8)}`,
			endpointId: id,
			eventId: `evt_test_${uid().slice(0, 8)}`,
			type: "message.received",
			status: "success",
			attempts: 1,
			nextAttemptAt: null,
			responseStatus: 200,
			error: null,
			createdAt: now,
			updatedAt: now,
		};
		this.webhookDeliveries.push(delivery);
		this.keepNewestDeliveries(id);
		return { ok: true, status: 200, error: null, deliveryId: delivery.id };
	}

	listWebhookDeliveries(id: string, limit = 50): WebhookDelivery[] {
		this.webhook(id);
		const capped = Math.min(Math.max(limit || 50, 1), 100);
		return this.webhookDeliveries
			.filter((delivery) => delivery.endpointId === id)
			.sort((a, b) => b.createdAt - a.createdAt)
			.slice(0, capped);
	}

	retryWebhookDelivery(id: string): WebhookDelivery {
		const delivery = this.webhookDeliveries.find((row) => row.id === id);
		if (!delivery) throw new HttpError(404, "Delivery not found");
		delivery.status = "success";
		delivery.attempts += 1;
		delivery.responseStatus = 200;
		delivery.error = null;
		delivery.nextAttemptAt = null;
		delivery.updatedAt = Date.now();
		return { ...delivery };
	}

	/** Each endpoint keeps the newest 100 rows, like the real directory. */
	private keepNewestDeliveries(endpointId: string): void {
		const rows = this.webhookDeliveries
			.filter((delivery) => delivery.endpointId === endpointId)
			.sort((a, b) => b.createdAt - a.createdAt);
		const keep = new Set(rows.slice(0, 100).map((delivery) => delivery.id));
		this.webhookDeliveries = this.webhookDeliveries.filter(
			(delivery) => delivery.endpointId !== endpointId || keep.has(delivery.id),
		);
	}

	// ---- Importing mail (demo) ---------------------------------------------------------------

	listImports(mailboxId: string): ImportJob[] {
		this.mailbox(mailboxId);
		return [...this.importJobs.values()]
			.filter((entry) => entry.mailboxId === mailboxId)
			.map((entry) => ({ ...entry.job }))
			.sort((a, b) => b.createdAt - a.createdAt);
	}

	getImport(mailboxId: string, id: string): ImportJob {
		return { ...this.importEntry(mailboxId, id).job };
	}

	createImport(mailboxId: string, input: CreateImportRequest): CreateImportResponse {
		this.mailbox(mailboxId);
		const kinds: ImportKind[] = ["mbox", "eml", "zip"];
		if (!kinds.includes(input.kind)) throw new HttpError(400, "Choose an .mbox, .eml or .zip file");
		if (!isSafeImportFilename(input.filename ?? "")) throw new HttpError(400, "Enter a file name without a path");
		if (!Number.isInteger(input.size) || input.size <= 0) throw new HttpError(400, "That file is empty");
		if (input.size > IMPORT_LIMITS.maxBytes) throw new HttpError(413, "Import files can be at most 2 GB");
		if (input.kind === "zip" && input.size > IMPORT_LIMITS.zipBytes) {
			throw new HttpError(413, "ZIP files can be at most 100 MB. Import the .eml files one by one instead.");
		}
		const id = `imp-${uid().slice(0, 8)}`;
		const job: ImportJob = {
			id,
			kind: input.kind,
			filename: input.filename,
			size: input.size,
			status: "running",
			cursor: null,
			imported: 0,
			skipped: 0,
			failed: 0,
			error: null,
			restoreId: null,
			createdAt: Date.now(),
			updatedAt: Date.now(),
		};
		const entry = { job, mailboxId, timers: [] as ReturnType<typeof setTimeout>[] };
		this.importJobs.set(id, entry);
		this.scheduleDemoImport(entry);
		return { importId: id, uploadId: `demo-${id}`, partSize: IMPORT_LIMITS.partSize };
	}

	/** No bytes are stored: the UI's parts are accepted and discarded. */
	uploadImportPart(mailboxId: string, id: string, partNumber: number): { etag: string } {
		this.importEntry(mailboxId, id);
		if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > IMPORT_LIMITS.maxParts) throw new HttpError(400, "Invalid part number");
		return { etag: `"demo-part-${partNumber}"` };
	}

	completeImport(mailboxId: string, id: string): ImportJob {
		return { ...this.importEntry(mailboxId, id).job };
	}

	pauseImport(mailboxId: string, id: string): ImportJob {
		const entry = this.importEntry(mailboxId, id);
		if (entry.job.status !== "running" && entry.job.status !== "queued") throw new HttpError(409, "This import isn't running");
		this.clearImportTimers(entry);
		entry.job.status = "paused";
		entry.job.updatedAt = Date.now();
		return { ...entry.job };
	}

	resumeImport(mailboxId: string, id: string): ImportJob {
		const entry = this.importEntry(mailboxId, id);
		if (entry.job.status !== "paused") throw new HttpError(409, "This import isn't paused");
		entry.job.status = "running";
		entry.job.updatedAt = Date.now();
		this.scheduleDemoImport(entry);
		return { ...entry.job };
	}

	cancelImport(mailboxId: string, id: string): ImportJob {
		const entry = this.importEntry(mailboxId, id);
		if (entry.job.status === "done") throw new HttpError(409, "This import already finished");
		this.clearImportTimers(entry);
		entry.job.status = "cancelled";
		entry.job.updatedAt = Date.now();
		return { ...entry.job };
	}

	private importEntry(mailboxId: string, id: string) {
		this.mailbox(mailboxId);
		const entry = this.importJobs.get(id);
		if (!entry || entry.mailboxId !== mailboxId) throw new HttpError(404, "Import not found");
		return entry;
	}

	private clearImportTimers(entry: { timers: ReturnType<typeof setTimeout>[] }) {
		for (const timer of entry.timers) clearTimeout(timer);
		entry.timers = [];
	}

	/** Adds two invented old messages a moment apart, so the progress list has something to show. */
	private scheduleDemoImport(entry: { job: ImportJob; mailboxId: string; timers: ReturnType<typeof setTimeout>[] }) {
		const timer = setTimeout(
			() => {
				entry.timers = entry.timers.filter((t) => t !== timer);
				if (entry.job.status !== "running") return;
				const store = this.mailboxes.get(entry.mailboxId)?.store;
				if (!store) return;
				const samples = [
					{
						from: { name: "Priya Shah", address: "priya@example.net" },
						subject: "Flight details for Lisbon",
						text: "Here are the flights and the hotel confirmation from our 2021 trip.\n\nPriya",
						at: Date.now() - 4 * 365 * 86_400_000,
					},
					{
						from: { name: "Billing", address: "billing@example.com" },
						subject: "Your invoice from 2019",
						text: "Thanks for your business. This copy was imported from an old mailbox archive.",
						at: Date.now() - 6 * 365 * 86_400_000,
					},
				];
				const next = samples[entry.job.imported];
				if (!next) {
					entry.job.status = "done";
					entry.job.updatedAt = Date.now();
					return;
				}
				store.importDemoMessage(next);
				entry.job.imported += 1;
				entry.job.cursor = String(entry.job.imported);
				entry.job.updatedAt = Date.now();
				this.scheduleDemoImport(entry);
			},
			entry.job.imported === 0 ? 900 : 1800,
		);
		entry.timers.push(timer);
	}

	// ---- Mail flow ----------------------------------------------------------------

	private addStore(info: Mailbox): DemoMailbox {
		const store = new DemoMailbox(info.id, info.address, info.displayName);
		store.aliases = this.aliasesFor(info.id);
		store.aliasNames = this.aliasNamesFor(info.id);
		store.onSent = (m) => this.afterSend(store, m);
		this.mailboxes.set(info.id, { info, store });
		return store;
	}

	/**
	 * Sent mail goes nowhere real. Mail to another demo mailbox is delivered there;
	 * anyone else writes back once, so the conversation shows a reply arriving.
	 */
	private afterSend(sender: DemoMailbox, m: StoredMessage) {
		const recipients = [...m.to, ...m.cc, ...m.bcc];
		const localFor = (address: string) => {
			const value = address.toLowerCase();
			return [...this.mailboxes.values()].find((x) => x.info.address === value || x.store.aliases.includes(value));
		};
		for (const r of recipients) {
			const local = localFor(r.address);
			if (local && local.store !== sender) {
				setTimeout(
					() =>
						local.store.receive({
							from: sender.me,
							to: m.to,
							cc: m.cc,
							subject: m.subject,
							html: m.html ?? undefined,
							attachments: m.attachments,
							deliveredTo: r.address,
						}),
					1500,
				);
			}
		}
		const external = recipients.find((r) => !localFor(r.address));
		if (!external || this.answered.has(m.threadId)) return;
		this.answered.add(m.threadId);
		const first = (external.name || external.address).split(/[\s@]/)[0];
		setTimeout(() => {
			sender.receive({
				from: external,
				to: [sender.me],
				subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`,
				text: `Thanks ${sender.displayName.split(" ")[0]} — got it! I'll take a look and get back to you.\n\n${first}\n\n(This reply was simulated by the demo. Nothing you send here leaves your browser.)`,
			});
		}, 9000);
	}

	/** Drips a few new messages into the inbox while the demo is open. */
	startLiveMail() {
		LIVE_MAIL.forEach((mail, i) => {
			setTimeout(
				() => {
					const box = this.mailboxes.get(mail.mailboxId);
					if (box) box.store.receive({ from: person(mail.from), to: [box.store.me], subject: mail.subject, text: mail.text });
				},
				25_000 + i * 90_000,
			);
		});
	}

	// ---- Seeding ------------------------------------------------------------------------

	/** A couple of aliases and a catch-all, so the admin page and the From picker have content. */
	private seedAliases() {
		if (!this.mailboxes.has("mbx-alex")) return;
		this.addAlias("me@example.com", "mbx-alex");
		this.addAlias("invoices@example.com", "mbx-alex", "Alex Billing");
		if (this.mailboxes.has("mbx-hello")) this.addAlias("partners@example.org", "mbx-hello", "Hello Partnerships");
		this.setCatchAll("example.com", "mbx-alex");
	}

	private seedTokens(created: number) {
		const firstMailbox = SEED_MAILBOXES[0]?.id ?? "";
		const token = (over: Partial<ApiToken> & Pick<ApiToken, "id" | "name" | "scopes" | "mailboxIds">): ApiToken => ({
			email: this.user.email,
			createdBy: this.user.email,
			createdAt: created + 30 * 86_400_000,
			expiresAt: null,
			lastUsedAt: null,
			lastUsedIp: null,
			revokedAt: null,
			...over,
		});
		this.tokens = [
			token({
				id: "tok-demo-claude",
				name: "Claude Desktop",
				scopes: ["mail:read", "mail:draft", "mail:send"],
				mailboxIds: [],
				lastUsedAt: Date.now() - 2 * 3_600_000,
				lastUsedIp: "203.0.113.10",
			}),
			token({
				id: "tok-demo-reports",
				name: "Monthly reports",
				scopes: ["mail:read"],
				mailboxIds: firstMailbox ? [firstMailbox] : [],
				lastUsedAt: Date.now() - 26 * 3_600_000,
				lastUsedIp: "203.0.113.24",
				expiresAt: Date.now() + 300 * 86_400_000,
			}),
			token({
				id: "tok-demo-old",
				name: "Retired script",
				scopes: ["mail:read"],
				mailboxIds: [],
				revokedAt: Date.now() - 7 * 86_400_000,
			}),
		];
	}

	private seedWebhooks(created: number) {
		const firstMailbox = SEED_MAILBOXES[0]?.id ?? "";
		const now = Date.now();
		const endpoint = (over: Partial<WebhookEndpoint> & Pick<WebhookEndpoint, "id" | "name" | "url" | "events">): WebhookEndpoint => ({
			mailboxIds: [],
			enabled: true,
			createdAt: created + 40 * 86_400_000,
			createdBy: this.user.email,
			consecutiveFailures: 0,
			failingSince: null,
			disabledAt: null,
			lastDelivery: null,
			...over,
		});
		this.webhooks = [
			endpoint({
				id: "wh-demo-billing",
				name: "Billing sync",
				url: "https://hooks.example.com/mailbox/events",
				events: ["message.received", "message.bounced"],
				mailboxIds: firstMailbox ? [firstMailbox] : [],
			}),
			endpoint({
				id: "wh-demo-crm",
				name: "Old CRM",
				url: "https://events.example.net/mail",
				events: ["message.sent", "message.opened", "message.clicked"],
				enabled: false,
				consecutiveFailures: 20,
				failingSince: now - 14 * 3_600_000,
				disabledAt: now - 2 * 3_600_000,
			}),
		];
		const delivery = (
			endpointId: string,
			id: string,
			type: WebhookDelivery["type"],
			status: WebhookDelivery["status"],
			minutesAgo: number,
			extra: Partial<WebhookDelivery> = {},
		): WebhookDelivery => ({
			id,
			endpointId,
			eventId: `evt_demo_${id}`,
			type,
			status,
			attempts: 1,
			nextAttemptAt: null,
			responseStatus: 200,
			error: null,
			createdAt: now - minutesAgo * 60_000,
			updatedAt: now - minutesAgo * 60_000,
			...extra,
		});
		this.webhookDeliveries = [
			delivery("wh-demo-billing", "whd-demo-1", "message.received", "success", 24, { responseStatus: 204 }),
			delivery("wh-demo-billing", "whd-demo-2", "message.bounced", "success", 180, { responseStatus: 200 }),
			delivery("wh-demo-billing", "whd-demo-3", "message.received", "failed", 400, {
				attempts: 6,
				responseStatus: 500,
				error: "HTTP 500",
			}),
			delivery("wh-demo-crm", "whd-demo-4", "message.sent", "failed", 300, {
				attempts: 6,
				responseStatus: 502,
				error: "HTTP 502",
			}),
		];
		this.webhookSecrets.set("wh-demo-billing", "whsec_demo_billing");
		this.webhookSecrets.set("wh-demo-crm", "whsec_demo_crm");
	}

	private seedApprovals() {
		const first = this.mailboxes.get(SEED_MAILBOXES[0]?.id ?? "")?.store;
		if (!first) return;
		const one = first.createDraft({
			to: [{ name: "Jordan Lee", address: "jordan@example.org" }],
			subject: "Invoice 4471 is ready",
			html: "<p>Hi Jordan,</p><p>Attached is invoice 4471 for October. Let me know if anything looks off.</p><p>Thanks,<br>Alex</p>",
		});
		first.requestApproval({ draftId: one.id, requestedBy: "tok-demo-claude", requestedByToken: "Claude Desktop" });
		const two = first.createDraft({
			to: [{ name: "Priya Shah", address: "priya@example.net" }],
			cc: [{ name: "Sam Ortiz", address: "sam@example.net" }],
			subject: "Re: Q4 planning notes",
			html: "<p>Hi Priya,</p><p>Here are the notes from our planning session. The timeline moved by a week.</p>",
		});
		first.requestApproval({ draftId: two.id, requestedBy: "tok-demo-reports", requestedByToken: "Monthly reports" });
	}

	private seedMailbox(seed: SeedMailbox, created: number) {
		const domain = seed.address.split("@")[1]!;
		const store = this.addStore({ id: seed.id, address: seed.address, domain, displayName: seed.displayName, createdAt: created, aliases: [] });
		store.settings.signature = seed.signature;
		if (seed.screener) store.settings.screener = true;
		const labelIds = new Map<string, string>();
		for (const l of seed.labels) labelIds.set(l.name, store.createLabel(l.name, l.color).id);

		const now = Date.now();
		let fileSeed = 0;
		seed.threads.forEach((t, ti) => {
			const threadId = `${seed.id}-t${ti + 1}`;
			store.threads.set(threadId, {
				id: threadId,
				bumpedAt: 0,
				snoozedUntil: t.snoozeHours ? now + t.snoozeHours * 3_600_000 : null,
				assignedTo: t.assignedTo?.toLowerCase() ?? null,
				notes: (t.notes ?? []).map((note, ni) => ({
					id: `${threadId}-n${ni + 1}`,
					threadId,
					author: note.author.toLowerCase(),
					body: note.body,
					mentions: (note.mentions ?? []).map((address) => address.toLowerCase()),
					createdAt: now - (note.hoursAgo ?? 0) * 3_600_000,
				})),
			});
			if (t.summary) this.summaries.set(threadId, t.summary);
			const userLabels = t.labels.flatMap((l) => (labelIds.has(l) ? [labelIds.get(l)!] : []));
			const has = (l: string) => t.labels.includes(l);
			const latestReceived = t.messages.map((m, i) => (m.from ? i : -1)).filter((i) => i >= 0).at(-1);

			t.messages.forEach((sm, mi) => {
				const at = now - sm.hoursAgo * 3_600_000;
				const mine = sm.from === null;
				const isDraft = !!t.draft && mine && mi === t.messages.length - 1;
				const labels = new Set<string>(userLabels);
				if (has("IMPORTANT")) labels.add("IMPORTANT");
				if (has("TRASH")) labels.add("TRASH");
				if (has("SPAM") && !mine) labels.add("SPAM");
				if (has("SCREENER") && !mine) labels.add("SCREENER");
				if (isDraft) labels.add("DRAFT");
				else if (mine) labels.add("SENT");
				if (!mine && has("INBOX")) labels.add(t.snoozeHours ? "SNOOZED" : "INBOX");
				if (mi === latestReceived) {
					if (t.unread) labels.add("UNREAD");
					if (has("STARRED")) labels.add("STARRED");
				}
				const attachments: StoredAttachment[] = (sm.attachments ?? []).map((a) => {
					const file = seedAttachmentFile(a, ++fileSeed + ti);
					const size = Math.floor(((file.dataUrl.length - file.dataUrl.indexOf(",") - 1) * 3) / 4);
					return { id: `att-${ti}-${mi}-${fileSeed}`, filename: a.filename, mimeType: file.mimeType, size, contentId: null, disposition: "attachment", dataUrl: file.dataUrl };
				});
				const from: EmailAddress = mine ? store.me : person(sm.from!);
				const to = sm.to?.map(person) ?? [store.me];
				const cc = sm.cc?.map(person) ?? [];
				store.messages.set(`${threadId}-m${mi + 1}`, {
					id: `${threadId}-m${mi + 1}`,
					threadId,
					messageId: isDraft ? null : `${threadId}-m${mi + 1}@${(from.address.split("@")[1] ?? "example.com")}`,
					from,
					to,
					cc,
					bcc: [],
					subject: mi === 0 ? t.subject : `Re: ${t.subject.replace(/^re:\s*/i, "")}`,
					text: sm.text ?? (sm.html ? htmlToPlain(sm.html) : null),
					html: sm.html ?? null,
					sentAt: at,
					receivedAt: at,
					deliveredTo: mine ? null : normalizeAddress(sm.to?.[0]?.[1] ?? store.address),
					labels,
					attachments,
					authResults: mine ? null : { spf: "pass", dkim: "pass", dmarc: "pass" },
					hasRaw: !mine,
					sendAt: null,
					sendError: null,
					version: 0,
				});
				// Older sent mail gets a plausible delivery history, so Sent has chips to show.
				if (mine && !isDraft) store.seedDelivery(`${threadId}-m${mi + 1}`, at, ti + mi);
				if (mine) store.recordContacts([...to, ...cc], "sent", at);
				else store.recordContacts([from], "received", at);
			});
		});
		// A few of the people you write to most, saved as contacts.
		const regulars = [...store.contacts.values()].filter((c) => c.sent > 0 && c.name).slice(0, 4);
		for (const c of regulars) store.saveContact(null, { name: c.name, emails: [c.address] });
	}
}

const person = ([name, address]: Person): EmailAddress => ({ name, address });

function htmlToPlain(html: string): string {
	const doc = new DOMParser().parseFromString(html, "text/html");
	return (doc.body.textContent ?? "").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim();
}
