import { ArrowLeft, LogOut, Settings, ShieldCheck } from "lucide-react";
import { Link } from "react-router";
import { useMe } from "~/lib/api";
import { signOut } from "~/lib/pwa";
import { Button } from "~/components/ui/button";

/** Account information and the Access sign-out link. Settings stay with each mailbox. */
export default function AccountPage() {
	const { data: me, isPending } = useMe();
	if (isPending) return <div className="min-h-svh bg-mail-canvas" aria-busy />;
	if (!me) {
		return (
			<main className="flex min-h-svh items-center justify-center bg-mail-canvas p-6 text-center text-sm">
				<p>Couldn't load your account.</p>
			</main>
		);
	}
	const home = me.mailboxes[0];
	return (
		<div className="min-h-svh bg-mail-canvas">
			<header className="flex h-16 items-center gap-3 px-4">
				<Button variant="ghost" size="icon-lg" className="rounded-full" asChild>
					<Link to={home ? `/mail/${home.id}/inbox` : "/"} aria-label="Back to mail">
						<ArrowLeft className="size-5" />
					</Link>
				</Button>
				<h1 className="text-xl">Account</h1>
			</header>
			<main className="mx-auto flex max-w-2xl flex-col gap-6 px-4 pb-16">
				<section className="rounded-2xl bg-mail-surface p-5 shadow-xs">
					<h2 className="text-base font-medium">Signed in as</h2>
					<p className="mt-1 text-sm">{me.email}</p>
					{me.isAdmin && (
						<p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
							<ShieldCheck className="size-4 text-primary" aria-hidden /> Administrator for this deployment
						</p>
					)}
					<div className="mt-4 flex flex-wrap gap-2">
						{me.isAdmin && (
							<Button variant="outline" asChild>
								<Link to="/admin">
									<Settings className="size-4" aria-hidden /> Manage mailboxes
								</Link>
							</Button>
						)}
						<Button variant="outline" asChild>
							<a
								href="/cdn-cgi/access/logout"
								onClick={(event) => {
									// Clear saved mail and push first, then leave through Access.
									event.preventDefault();
									void signOut();
								}}
							>
								<LogOut className="size-4" aria-hidden /> Sign out
							</a>
						</Button>
					</div>
					<p className="mt-3 text-xs text-muted-foreground">
						Sign-out uses Cloudflare Access. Local development has no Access session, so this link does nothing useful
						there.
					</p>
				</section>
				<section className="rounded-2xl bg-mail-surface p-5 shadow-xs">
					<h2 className="text-base font-medium">Mailboxes</h2>
					{me.mailboxes.length === 0 ? (
						<p className="mt-2 text-sm text-muted-foreground">You cannot open any mailbox yet.</p>
					) : (
						<ul className="mt-3 divide-y rounded-lg border">
							{me.mailboxes.map((mailbox) => (
								<li key={mailbox.id} className="flex flex-wrap items-center gap-2 p-3 text-sm">
									<span className="font-medium">{mailbox.displayName}</span>
									<span className="text-muted-foreground">&lt;{mailbox.address}&gt;</span>
									<span className="ml-auto rounded-full bg-muted px-2 py-0.5 text-xs">{mailbox.role}</span>
									<Button variant="ghost" size="sm" asChild>
										<Link to={`/mail/${mailbox.id}/inbox`}>Open</Link>
									</Button>
								</li>
							))}
						</ul>
					)}
				</section>
			</main>
		</div>
	);
}
