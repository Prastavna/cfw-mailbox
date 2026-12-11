# AGENTS.md

Rules for agents and people working in this repository.

## One deployment hostname, and it isn't in here

This project has exactly one production deployment hostname. That hostname is
deployment state: it lives in the Cloudflare account (custom domain + Access
application), never in this repository. It must not appear in code,
configuration, docs, tests, fixtures, CI or commit messages.

- Never add or reference another deployment hostname: no second custom domain, no
  `workers.dev` hostname, no preview URL, no Pages/static host, no tunnel and no
  third-party deployment (`*.pages.dev`, `*.vercel.app`, `*.netlify.app`,
  `ngrok`, and so on). `workers_dev` and `preview_urls` stay `false`.
- Don't hard-code a production hostname as a default. Origins are derived from
  the request (`APP_ORIGIN` falls back to the origin that sent the message);
  examples use `example.com`, `example.test` or `localhost` only.
- Don't link to hosted copies or mirrors of this app, except the fake-data demo
  below.
- If a change seems to need a new domain, hostname or outbound host, stop and
  ask first.

The one exception is the static demo published by `.github/workflows/pages.yml`
at the repository's GitHub Pages URL. It answers every API call in the browser
from invented mail in `app/demo/seed.ts`, talks to no server and carries no real
domain. Keep it that way: never point the demo at the real API, real mail or a
production hostname.

One deployment hostname is not the same as many mail domains. A deployment
serves one hostname, and admins can add many mail domains to it in the app. The
hostname is Cloudflare deployment state; the mail domains are registry data.

Administrators are global. `ADMIN_EMAILS` and registry admins manage every
domain, mailbox and member on the deployment. A mailbox role limits one mailbox
only.

Two outbound hosts are deliberate. `workers/lib/releases.ts` asks
`github.com/Prastavna/cfw-mailbox/releases.atom` for the latest release so
administrators can see that an update exists. It sends nothing but the version
in its User-Agent, is cached for six hours in the registry Durable Object, and
is disabled with `UPDATE_CHECK=off`. `workers/api/events-setup.ts` asks
`api.cloudflare.com` only when an administrator clicks **Subscribe sending
domains**, and only when `EVENTS_SETUP_TOKEN` is set. It sends the domain names,
zone IDs, queue ID and subscription body; it never sends mail bodies or a
secret. That is the whole allowance: don't add another host the Worker talks to
on its own without asking first.

`pnpm run check:isolation` enforces these rules (CI runs it on every push and
pull request). It fails on extra git remotes, refs fetched from another
repository, routes or `workers_dev`/`preview_urls` in `wrangler.jsonc`, other
deployment hosts, links to other repositories, and absolute paths. Extend its
allowlist only for something that genuinely belongs to this project.

## Commits: this repository only

- Commit only files in this repository. Never stage, amend or push work from
  another project, another checkout or a shared directory.
- Stage explicit paths (`git add <path>`); don't sweep in unrelated files or
  directories.
- `origin` is this repository. Don't add remotes, forks or mirrors.
- Don't rewrite published history on `main` (amend, rebase, reset, force-push)
  without explicit approval.
- Keep secrets out: `.dev.vars*` is gitignored; only `.dev.vars.example` with
  empty values is committed.
