import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, AtSign, ChevronDown, ChevronRight, Download, Globe, History, Inbox, Plus, Trash2, Upload, UserPlus } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import type { Alias, AuditEntry, BackupData, Domain, DomainHealth, Mailbox, MailboxRole, Member, RestoreResult } from "../../shared/api";
import { ConfirmDialog } from "~/components/mail/LabelDialog";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { TooltipProvider } from "~/components/ui/tooltip";
import { apiFetch, queryKeys, useMe } from "~/lib/api";
import { formatRelativeShort } from "~/lib/format";
import { cn } from "~/lib/utils";
import type { Route } from "./+types/admin";

export function meta(_: Route.MetaArgs) {
	return [{ title: "Manage mailboxes - Mail" }];
}

const adminKeys = {
	domains: ["admin", "domains"] as const,
	mailboxes: ["admin", "mailboxes"] as const,
	members: (id: string) => ["admin", "members", id] as const,
	aliases: (id: string) => ["admin", "aliases", id] as const,
	audit: ["admin", "audit"] as const,
	health: ["admin", "health"] as const,
};

/** Admin screen: domains this install serves, mailboxes on them, and who can open each. */
export default function AdminPage() {
	const { data: me, isPending } = useMe();

	if (isPending) return <div className="min-h-svh bg-mail-canvas" aria-busy />;
	if (!me?.isAdmin) {
		return (
			<main className="flex min-h-svh items-center justify-center bg-mail-canvas p-6 text-center text-sm">
				<p>
					Only administrators can manage mailboxes.{" "}
					<Link to="/" className="text-primary underline">
						Back to mail
					</Link>
				</p>
			</main>
		);
	}

	return (
		<TooltipProvider>
			<div className="min-h-svh bg-mail-canvas">
				<header className="flex h-16 items-center gap-3 px-4">
					<Button variant="ghost" size="icon-lg" className="rounded-full" asChild>
						<Link to="/" aria-label="Back to mail">
							<ArrowLeft className="size-5" />
						</Link>
					</Button>
					<h1 className="text-xl">Manage mailboxes</h1>
					<span className="text-muted-foreground ml-auto text-sm">{me.email}</span>
				</header>
				<main className="mx-auto flex max-w-4xl flex-col gap-6 px-4 pb-16">
					<DomainsSection />
					<MailboxesSection />
					<BackupSection />
					<AuditSection />
				</main>
			</div>
		</TooltipProvider>
	);
}

function Section({ title, icon: Icon, children }: { title: string; icon: typeof Globe; children: React.ReactNode }) {
	return (
		<section className="rounded-2xl bg-mail-surface p-5 shadow-xs">
			<h2 className="mb-4 flex items-center gap-2 text-base font-medium">
				<Icon className="size-5 text-muted-foreground" aria-hidden /> {title}
			</h2>
			{children}
		</section>
	);
}

function useInvalidateAll() {
	const queryClient = useQueryClient();
	return () => {
		queryClient.invalidateQueries({ queryKey: ["admin"] });
		queryClient.invalidateQueries({ queryKey: queryKeys.me });
	};
}

// ---- Domains -----------------------------------------------------------------

function DomainsSection() {
	const { data: domains } = useQuery({ queryKey: adminKeys.domains, queryFn: () => apiFetch<Domain[]>("/admin/domains") });
	const { data: mailboxes } = useQuery({ queryKey: adminKeys.mailboxes, queryFn: () => apiFetch<Mailbox[]>("/admin/mailboxes") });
	const { data: health } = useQuery({ queryKey: adminKeys.health, queryFn: () => apiFetch<DomainHealth[]>("/admin/domains/health") });
	const invalidate = useInvalidateAll();
	const [domain, setDomain] = useState("");
	const [removing, setRemoving] = useState<string | null>(null);

	const add = useMutation({
		mutationFn: (d: string) => apiFetch<Domain>("/admin/domains", { method: "POST", body: JSON.stringify({ domain: d }) }),
		onSuccess: (d) => {
			toast(`Added ${d.domain}.`);
			setDomain("");
			invalidate();
		},
		onError: (err) => toast.error(err.message),
	});
	const remove = useMutation({
		mutationFn: (d: string) => apiFetch(`/admin/domains/${encodeURIComponent(d)}`, { method: "DELETE" }),
		onSuccess: (_, d) => {
			toast(`Removed ${d}.`);
			invalidate();
		},
		onError: (err) => toast.error(err.message),
	});
	const setCatchAll = useMutation({
		mutationFn: ({ domain, mailboxId }: { domain: string; mailboxId: string | null }) =>
			apiFetch<Domain>(`/admin/domains/${encodeURIComponent(domain)}/catch-all`, {
				method: "PUT",
				body: JSON.stringify({ mailboxId }),
			}),
		onSuccess: (d) => {
			toast(d.catchAllMailboxId ? `Catch-all for ${d.domain} updated.` : `Catch-all for ${d.domain} cleared.`);
			invalidate();
		},
		onError: (err) => toast.error(err.message),
	});

	return (
		<Section title="Domains" icon={Globe}>
			<p className="text-muted-foreground mb-4 text-sm">
				For each domain, turn on Cloudflare Email Routing and add a catch-all rule that sends to this Worker. Mail to addresses
				without a mailbox or alias is rejected, unless the domain has a catch-all mailbox.
			</p>
			<ul className="mb-4 divide-y rounded-lg border">
				{domains?.length === 0 && <li className="text-muted-foreground p-3 text-sm">No domains yet.</li>}
				{domains?.map((d) => {
					const info = health?.find((h) => h.domain === d.domain);
					return (
						<li key={d.domain} className="p-3 text-sm">
							<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
								<span className="font-medium">{d.domain}</span>
								<label className="ml-auto flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
									Catch-all
									<select
										aria-label={`Catch-all for ${d.domain}`}
										value={d.catchAllMailboxId ?? ""}
										onChange={(e) => setCatchAll.mutate({ domain: d.domain, mailboxId: e.target.value || null })}
										className="h-7 min-w-0 max-w-[14rem] rounded-md border bg-transparent px-1 text-xs"
									>
										<option value="">None (reject)</option>
										{mailboxes
											?.filter((m) => m.domain === d.domain)
											.map((m) => (
												<option key={m.id} value={m.id}>
													{m.address}
												</option>
											))}
									</select>
								</label>
								<Button variant="ghost" size="icon-sm" onClick={() => setRemoving(d.domain)} aria-label={`Remove ${d.domain}`}>
									<Trash2 className="size-4" />
								</Button>
							</div>
							{info && (
								<div className="mt-2 flex flex-wrap gap-1.5 text-xs">
									{info.checks.map((check) => (
										<span
											key={check.id}
											className={cn(
												"rounded-full border px-2 py-0.5",
												check.state === "ok" && "border-green-600/30 bg-green-600/10 text-green-800 dark:text-green-300",
												check.state === "warn" && "border-amber-600/30 bg-amber-600/10 text-amber-800 dark:text-amber-300",
												check.state === "info" && "border-border bg-muted/50 text-muted-foreground",
											)}
											title={check.detail}
										>
											{check.label}:{" "}
											{check.id === "receiving" || check.id === "sending"
												? check.state === "ok"
													? `seen ${formatRelativeShort(check.id === "receiving" ? info.lastReceivedAt! : info.lastSentAt!)}`
													: "not yet"
												: check.detail}
										</span>
									))}
								</div>
							)}
						</li>
					);
				})}
			</ul>
			<form
				className="flex items-end gap-2"
				onSubmit={(e) => {
					e.preventDefault();
					add.mutate(domain.trim());
				}}
			>
				<div className="flex flex-1 flex-col gap-1.5">
					<Label htmlFor="new-domain">Add domain</Label>
					<Input id="new-domain" placeholder="example.com" value={domain} onChange={(e) => setDomain(e.target.value)} />
				</div>
				<Button type="submit" disabled={!domain.trim() || add.isPending}>
					<Plus className="size-4" /> Add
				</Button>
			</form>
			<ConfirmDialog
				open={removing !== null}
				onOpenChange={(o) => !o && setRemoving(null)}
				title={`Remove ${removing}?`}
				description="Only domains without mailboxes can be removed."
				confirmLabel="Remove"
				onConfirm={() => remove.mutate(removing!)}
			/>
		</Section>
	);
}

// ---- Mailboxes ---------------------------------------------------------------

function MailboxesSection() {
	const { data: domains } = useQuery({ queryKey: adminKeys.domains, queryFn: () => apiFetch<Domain[]>("/admin/domains") });
	const { data: mailboxes } = useQuery({ queryKey: adminKeys.mailboxes, queryFn: () => apiFetch<Mailbox[]>("/admin/mailboxes") });
	const invalidate = useInvalidateAll();
	const [local, setLocal] = useState("");
	const [domain, setDomain] = useState("");
	const [displayName, setDisplayName] = useState("");
	const [owner, setOwner] = useState("");
	const [open, setOpen] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<Mailbox | null>(null);
	const chosenDomain = domain || domains?.[0]?.domain || "";

	const create = useMutation({
		mutationFn: () =>
			apiFetch<Mailbox>("/admin/mailboxes", {
				method: "POST",
				body: JSON.stringify({
					address: `${local.trim()}@${chosenDomain}`,
					displayName: displayName.trim(),
					...(owner.trim() ? { ownerEmail: owner.trim() } : {}),
				}),
			}),
		onSuccess: (m) => {
			toast(`Created ${m.address}.`);
			setLocal("");
			setDisplayName("");
			setOwner("");
			invalidate();
		},
		onError: (err) => toast.error(err.message),
	});
	const remove = useMutation({
		mutationFn: (id: string) => apiFetch(`/admin/mailboxes/${id}`, { method: "DELETE" }),
		onSuccess: () => {
			toast("Mailbox removed.");
			invalidate();
		},
		onError: (err) => toast.error(err.message),
	});

	return (
		<Section title="Mailboxes" icon={Inbox}>
			<ul className="mb-6 divide-y rounded-lg border">
				{mailboxes?.length === 0 && <li className="text-muted-foreground p-3 text-sm">No mailboxes yet.</li>}
				{mailboxes?.map((m) => (
					<li key={m.id} className="text-sm">
						<div className="flex items-center gap-2 p-3">
							<button
								type="button"
								onClick={() => setOpen(open === m.id ? null : m.id)}
								className="flex flex-1 items-center gap-2 text-left"
								aria-expanded={open === m.id}
							>
								{open === m.id ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
								<span className="font-medium">{m.displayName}</span>
								<span className="text-muted-foreground">&lt;{m.address}&gt;</span>
							</button>
							<Button variant="ghost" size="sm" asChild>
								<Link to={`/mail/${m.id}/inbox`}>Open</Link>
							</Button>
							<Button variant="ghost" size="icon-sm" onClick={() => setDeleting(m)} aria-label={`Delete ${m.address}`}>
								<Trash2 className="size-4" />
							</Button>
						</div>
						{open === m.id && (
							<>
								<Aliases mailbox={m} />
								<Members mailbox={m} />
							</>
						)}
					</li>
				))}
			</ul>

			<h3 className="mb-3 text-sm font-medium">New mailbox</h3>
			{domains?.length === 0 ? (
				<p className="text-muted-foreground text-sm">Add a domain first.</p>
			) : (
				<form
					className="grid gap-3 sm:grid-cols-2"
					onSubmit={(e) => {
						e.preventDefault();
						create.mutate();
					}}
				>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="mb-local">Address</Label>
						<div className="flex items-center gap-1">
							<Input id="mb-local" placeholder="hello" value={local} onChange={(e) => setLocal(e.target.value)} />
							<span className="text-muted-foreground">@</span>
							<select
								aria-label="Domain"
								value={chosenDomain}
								onChange={(e) => setDomain(e.target.value)}
								className="h-8 rounded-lg border bg-transparent px-2 text-sm"
							>
								{domains?.map((d) => (
									<option key={d.domain} value={d.domain}>
										{d.domain}
									</option>
								))}
							</select>
						</div>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="mb-name">Display name</Label>
						<Input id="mb-name" placeholder="Hello" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
					</div>
					<div className="flex flex-col gap-1.5 sm:col-span-2">
						<Label htmlFor="mb-owner">Owner (optional)</Label>
						<Input
							id="mb-owner"
							type="email"
							placeholder="person@company.com — the email they sign in with"
							value={owner}
							onChange={(e) => setOwner(e.target.value)}
						/>
					</div>
					<div className="sm:col-span-2">
						<Button type="submit" disabled={!local.trim() || !displayName.trim() || create.isPending}>
							<Plus className="size-4" /> Create mailbox
						</Button>
					</div>
				</form>
			)}

			<ConfirmDialog
				open={deleting !== null}
				onOpenChange={(o) => !o && setDeleting(null)}
				title={`Delete ${deleting?.address}?`}
				description="The address stops receiving mail and nobody can open it any more. Stored messages are not purged yet."
				confirmLabel="Delete mailbox"
				onConfirm={() => remove.mutate(deleting!.id)}
			/>
		</Section>
	);
}

function Aliases({ mailbox }: { mailbox: Mailbox }) {
	const queryClient = useQueryClient();
	const key = adminKeys.aliases(mailbox.id);
	const { data: aliases } = useQuery({ queryKey: key, queryFn: () => apiFetch<Alias[]>(`/admin/aliases?mailboxId=${mailbox.id}`) });
	const { data: domains } = useQuery({ queryKey: adminKeys.domains, queryFn: () => apiFetch<Domain[]>("/admin/domains") });
	const [local, setLocal] = useState("");
	const [displayName, setDisplayName] = useState("");
	const [domain, setDomain] = useState(mailbox.domain);
	const chosenDomain = domain || mailbox.domain;
	const refresh = () => {
		queryClient.invalidateQueries({ queryKey: key });
		queryClient.invalidateQueries({ queryKey: adminKeys.mailboxes });
		queryClient.invalidateQueries({ queryKey: queryKeys.me });
	};

	const save = useMutation({
		mutationFn: () =>
			apiFetch<Alias>("/admin/aliases", {
				method: "POST",
				body: JSON.stringify({ address: `${local.trim()}@${chosenDomain}`, mailboxId: mailbox.id, displayName: displayName.trim() }),
			}),
		onSuccess: (a) => {
			toast(`Added alias ${a.address}.`);
			setLocal("");
			setDisplayName("");
			refresh();
		},
		onError: (err) => toast.error(err.message),
	});
	const rename = useMutation({
		mutationFn: ({ address, name }: { address: string; name: string }) =>
			apiFetch<Alias>(`/admin/aliases/${encodeURIComponent(address)}`, {
				method: "PATCH",
				body: JSON.stringify({ displayName: name }),
			}),
		onSuccess: (a) => {
			toast(`Updated the name for ${a.address}.`);
			refresh();
		},
		onError: (err) => toast.error(err.message),
	});
	const remove = useMutation({
		mutationFn: (address: string) => apiFetch(`/admin/aliases/${encodeURIComponent(address)}`, { method: "DELETE" }),
		onSuccess: (_, address) => {
			toast(`Removed ${address}.`);
			refresh();
		},
		onError: (err) => toast.error(err.message),
	});

	return (
		<div className="border-t bg-mail-canvas/50 px-9 py-3">
			<p className="text-muted-foreground mb-2 flex items-center gap-1.5 text-xs">
				<AtSign className="size-3.5" aria-hidden /> Aliases: other addresses on a served domain that deliver here.
			</p>
			<ul className="mb-3 flex flex-col gap-1">
				{aliases?.length === 0 && <li className="text-muted-foreground text-sm">No aliases yet.</li>}
				{aliases?.map((a) => (
					<li key={a.address} className="flex flex-wrap items-center gap-2">
						<span className="min-w-0 flex-1 truncate">
							{a.displayName && <span className="font-medium">{a.displayName} </span>}
							<span>{a.address}</span>
						</span>
						<Input
							defaultValue={a.displayName}
							key={`${a.address}:${a.displayName}`}
							placeholder="Name (optional)"
							aria-label={`Display name for ${a.address}`}
							className="h-7 max-w-[10rem]"
							onBlur={(e) => {
								if (e.target.value.trim() !== a.displayName) rename.mutate({ address: a.address, name: e.target.value.trim() });
							}}
							onKeyDown={(e) => {
								if (e.key === "Enter") e.currentTarget.blur();
							}}
						/>
						<Button
							variant="ghost"
							size="icon-xs"
							onClick={() => remove.mutate(a.address)}
							aria-label={`Remove alias ${a.address}`}
						>
							<Trash2 className="size-3.5" />
						</Button>
					</li>
				))}
			</ul>
			<form
				className="flex flex-wrap items-center gap-2"
				onSubmit={(e) => {
					e.preventDefault();
					save.mutate();
				}}
			>
				<Input
					placeholder="alias"
					value={local}
					onChange={(e) => setLocal(e.target.value)}
					aria-label="Alias local part"
					className="h-7 min-w-0 max-w-[10rem] flex-1"
				/>
				<span className="text-muted-foreground text-xs">@</span>
				<select
					aria-label="Alias domain"
					value={chosenDomain}
					onChange={(e) => setDomain(e.target.value)}
					className="h-7 min-w-0 max-w-[10rem] rounded-md border bg-transparent px-1 text-xs"
				>
					{domains?.map((d) => (
						<option key={d.domain} value={d.domain}>
							{d.domain}
						</option>
					))}
				</select>
				<Input
					placeholder="Name (optional)"
					value={displayName}
					onChange={(e) => setDisplayName(e.target.value)}
					aria-label="Alias display name"
					className="h-7 max-w-[10rem]"
				/>
				<Button type="submit" size="sm" disabled={!local.trim() || save.isPending}>
					<Plus className="size-3.5" /> Add alias
				</Button>
			</form>
		</div>
	);
}

function Members({ mailbox }: { mailbox: Mailbox }) {
	const queryClient = useQueryClient();
	const key = adminKeys.members(mailbox.id);
	const { data: members } = useQuery({ queryKey: key, queryFn: () => apiFetch<Member[]>(`/admin/mailboxes/${mailbox.id}/members`) });
	const [email, setEmail] = useState("");
	const [role, setRole] = useState<MailboxRole>("member");
	const refresh = () => {
		queryClient.invalidateQueries({ queryKey: key });
		queryClient.invalidateQueries({ queryKey: queryKeys.me });
	};

	const save = useMutation({
		mutationFn: (m: { email: string; role: MailboxRole }) =>
			apiFetch(`/admin/mailboxes/${mailbox.id}/members`, { method: "PUT", body: JSON.stringify(m) }),
		onSuccess: () => {
			setEmail("");
			refresh();
		},
		onError: (err) => toast.error(err.message),
	});
	const remove = useMutation({
		mutationFn: (e: string) => apiFetch(`/admin/mailboxes/${mailbox.id}/members/${encodeURIComponent(e)}`, { method: "DELETE" }),
		onSuccess: refresh,
		onError: (err) => toast.error(err.message),
	});

	return (
		<div className="border-t bg-mail-canvas/50 px-9 py-3">
			<p className="text-muted-foreground mb-2 text-xs">People who can open this mailbox (admins always can).</p>
			<ul className="mb-3 flex flex-col gap-1">
				{members?.length === 0 && <li className="text-muted-foreground text-sm">Nobody yet.</li>}
				{members?.map((m) => (
					<li key={m.userEmail} className="flex items-center gap-2">
						<span className="flex-1 truncate">{m.userEmail}</span>
						<select
							aria-label={`Role for ${m.userEmail}`}
							value={m.role}
							onChange={(e) => save.mutate({ email: m.userEmail, role: e.target.value as MailboxRole })}
							className="h-7 rounded-md border bg-transparent px-1 text-xs"
						>
							<option value="member">Member</option>
							<option value="owner">Owner</option>
							<option value="viewer">Viewer (read-only)</option>
						</select>
						<Button variant="ghost" size="icon-xs" onClick={() => remove.mutate(m.userEmail)} aria-label={`Remove ${m.userEmail}`}>
							<Trash2 className="size-3.5" />
						</Button>
					</li>
				))}
			</ul>
			<form
				className="flex items-center gap-2"
				onSubmit={(e) => {
					e.preventDefault();
					save.mutate({ email: email.trim(), role });
				}}
			>
				<Input
					type="email"
					placeholder="person@company.com"
					value={email}
					onChange={(e) => setEmail(e.target.value)}
					aria-label="Email to add"
					className="h-7"
				/>
				<select
					aria-label="Role"
					value={role}
					onChange={(e) => setRole(e.target.value as MailboxRole)}
					className="h-7 rounded-md border bg-transparent px-1 text-xs"
				>
					<option value="member">Member</option>
					<option value="owner">Owner</option>
					<option value="viewer">Viewer (read-only)</option>
				</select>
				<Button type="submit" size="sm" disabled={!email.trim() || save.isPending}>
					<UserPlus className="size-3.5" /> Add
				</Button>
			</form>
		</div>
	);
}

// ---- Backup and restore ------------------------------------------------------

function BackupSection() {
	const invalidate = useInvalidateAll();
	const [backup, setBackup] = useState<BackupData | null>(null);
	const [filename, setFilename] = useState("");
	const [result, setResult] = useState<RestoreResult | null>(null);
	const [downloading, setDownloading] = useState(false);

	const restore = useMutation({
		mutationFn: ({ dryRun, data }: { dryRun: boolean; data: BackupData }) =>
			apiFetch<RestoreResult>("/admin/backup/restore", {
				method: "POST",
				body: JSON.stringify({ dryRun, backup: data }),
			}),
		onSuccess: (outcome) => {
			setResult(outcome);
			if (!outcome.dryRun) {
				toast("Backup restored.");
				setBackup(null);
				setFilename("");
				invalidate();
			}
		},
		onError: (err) => toast.error(`Couldn't restore the backup: ${err.message}`),
	});

	const download = async () => {
		setDownloading(true);
		try {
			const data = await apiFetch<BackupData>("/admin/backup");
			const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
			const url = URL.createObjectURL(blob);
			const link = document.createElement("a");
			link.href = url;
			link.download = `cfw-mailbox-backup-${new Date().toISOString().slice(0, 10)}.json`;
			link.click();
			URL.revokeObjectURL(url);
		} catch (err) {
			toast.error(`Couldn't build the backup: ${(err as Error).message}`);
		} finally {
			setDownloading(false);
		}
	};

	const summary = result?.summary;

	return (
		<Section title="Backup and restore" icon={Download}>
			<p className="text-muted-foreground mb-4 text-sm">
				A backup holds the directory: domains, mailboxes, aliases, members and webhook endpoints, with mailbox IDs kept so a restore
				reconnects to surviving mail. It does not hold mail bodies (export a mailbox as mbox), API tokens or personal settings.
				Webhook secrets stay sealed and need the same <code>ENCRYPTION_KEY</code> to be usable.
			</p>
			<div className="mb-4 flex flex-wrap items-center gap-2">
				<Button variant="outline" onClick={() => void download()} disabled={downloading}>
					<Download className="size-4" /> {downloading ? "Preparing…" : "Download backup"}
				</Button>
				<label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-md border bg-transparent px-4 text-sm font-medium hover:bg-muted">
					<Upload className="size-4" /> Choose a backup file
					<input
						type="file"
						accept="application/json,.json"
						className="sr-only"
						onChange={(event) => {
							const file = event.target.files?.[0];
							event.target.value = "";
							if (!file) return;
							if (file.size > 1_000_000) {
								toast.error("Backup files are read in one request; this one is over 1 MB.");
								return;
							}
							void file.text().then((text) => {
								try {
									const data = JSON.parse(text) as BackupData;
									setBackup(data);
									setFilename(file.name);
									setResult(null);
									restore.mutate({ dryRun: true, data });
								} catch {
									toast.error("That file isn't a JSON backup.");
								}
							});
						}}
					/>
				</label>
			</div>
			{filename && <p className="mb-2 text-sm">{filename}</p>}
			{summary && (
				<div className="rounded-lg border p-3 text-sm">
					<p className="font-medium">
						{result.dryRun ? "This is what would be added:" : "Added:"} {summary.domains} domain{summary.domains === 1 ? "" : "s"},{" "}
						{summary.mailboxes} mailbox{summary.mailboxes === 1 ? "" : "es"}, {summary.aliases} aliases, {summary.members} members,{" "}
						{summary.webhooks} webhooks.
					</p>
					<p className="text-muted-foreground mt-1 text-xs">
						{summary.skipped} entr{summary.skipped === 1 ? "y was" : "ies were"} already present or couldn't be restored.
					</p>
					{result.dryRun && backup && (
						<Button
							className="mt-3"
							size="sm"
							disabled={restore.isPending}
							onClick={() => restore.mutate({ dryRun: false, data: backup })}
						>
							Restore these items
						</Button>
					)}
				</div>
			)}
		</Section>
	);
}

// ---- Audit log ---------------------------------------------------------------

const AUDIT_LABELS: Record<AuditEntry["action"], string> = {
	"domain.added": "Added a domain",
	"domain.removed": "Removed a domain",
	"domain.catch_all": "Changed a domain's catch-all",
	"mailbox.created": "Created a mailbox",
	"mailbox.deleted": "Deleted a mailbox",
	"alias.created": "Added an alias",
	"alias.removed": "Removed an alias",
	"alias.renamed": "Renamed an alias",
	"member.added": "Changed a member",
	"member.removed": "Removed a member",
	"token.created": "Created an API token",
	"token.revoked": "Revoked an API token",
	"webhook.created": "Added a webhook",
	"webhook.updated": "Changed a webhook",
	"webhook.removed": "Removed a webhook",
	"webhook.secret_rotated": "Rotated a webhook secret",
	"backup.restored": "Restored a backup",
};

function AuditSection() {
	const { data: entries } = useQuery({
		queryKey: adminKeys.audit,
		queryFn: () => apiFetch<AuditEntry[]>("/admin/audit?limit=100"),
	});
	return (
		<Section title="Activity log" icon={History}>
			<p className="text-muted-foreground mb-4 text-sm">
				The newest {entries?.length ?? 0} administrative changes. Tokens act for the person they belong to, and their ID is shown
				too. Mail itself is never recorded here.
			</p>
			{entries?.length === 0 ? (
				<p className="text-muted-foreground text-sm">Nothing yet.</p>
			) : (
				<ul className="divide-y rounded-lg border">
					{entries?.map((entry) => (
						<li key={entry.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 p-3 text-sm">
							<span className="font-medium">{AUDIT_LABELS[entry.action] ?? entry.action}</span>
							<span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{entry.target}</span>
							<span className="ml-auto text-xs text-muted-foreground" title={new Date(entry.createdAt).toLocaleString()}>
								{formatRelativeShort(entry.createdAt)}
							</span>
							<span className="w-full text-xs text-muted-foreground">
								{entry.actor}
								{entry.actorKind === "token" && entry.actorToken ? ` via token ${entry.actorToken}` : ""}
								{entry.detail && Object.keys(entry.detail).length ? ` — ${Object.entries(entry.detail).map(([k, v]) => `${k}: ${String(v)}`).join(", ")}` : ""}
							</span>
						</li>
					))}
				</ul>
			)}
		</Section>
	);
}
