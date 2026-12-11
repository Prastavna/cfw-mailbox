# Development

## Layout

```
app/                 React UI
  routes/            / → last mailbox; /mail/:mailboxId/:folder[/:threadId]
    extension-page.tsx  /mail/:mailboxId/ext/:extensionId, from the UI registry
  components/mail/   Header, account switcher, sidebar, thread list, conversation view
    compose/         Compose windows, TipTap editor, recipient chips
  components/extensions/  Extensions launcher (the 9-dot menu), ExtensionHost and each extension's UI
    registry.ts        Each extension's icon, settings and the surfaces it adds
  lib/email-html.ts  Sanitises HTML mail for a sandboxed iframe (DOMPurify + CSP)
  lib/compose*.ts    Reply recipients, quoting, signature; compose window store
  lib/shortcuts.ts   Keyboard shortcuts
  demo/              Static showcase only: fake data and an in-browser stand-in for the API
shared/              Types and helpers used by both browser and Worker
workers/
  app.ts             Worker entry: /api → Hono, everything else → React Router
  index.ts           Dispatch: /api, /t/ (open pixel), /c/ (click redirect), /internal/import, /mcp
  api/               HTTP API
  auth/access.ts     Cloudflare Access JWT verification (+ local dev mode)
  registry/          RegistryDO: domains, mailboxes, members (one global instance), snapshot queue
  backup/            Snapshot keys, a streaming ZIP writer and an R2 multipart stream writer
  mailbox/           MailboxDO: one per mailbox; threads, messages, labels, drafts, outbox,
                     search, snooze, contacts and address book, filters, vacation replies, Trash purge
  email/inbound.ts   Email Routing handler
  email/outbound.ts  Builds Email Service payloads; explains send errors
  mcp/               MCP server served at /mcp
  push/              Web Push: VAPID and payload encryption (webpush.ts), new-mail notifications
  email/export.ts    mbox and .eml.zip export (mbox.ts: mboxrd escaping; mime.ts: rebuilds sent mail)
  lib/security-headers.ts  Headers added to every response
  lib/crypto.ts      Encrypts users' secrets (AI keys) with ENCRYPTION_KEY
extensions/          Optional features, one folder each
  registry.ts        The server list: /api/extensions, status per user, route mounting
  ai/                AI Assistant: provider config, prompts and routes
  tracking/          Open Tracking: signed pixel URLs and the public /t/ route
  templates/         Templates: saved messages, per user
  followups/         Follow-ups: per-user reminders set when sending
  unsubscribe/       Unsubscribe: List-Unsubscribe headers, one-click where offered
  calendar/          Calendar: per-user events in a month grid, plus an optional sidebar mini month
public/sw.js         Service worker: offline app and mail, notifications (app/lib/pwa.ts drives it)
test/                Vitest tests that run in workerd (fixtures/: mail as real clients send it)
e2e/                 Playwright tests against `pnpm dev`
skills/              Agent skills for this project, installable with `npx skills add`
```

## Local development

```bash
pnpm install
pnpm dev
```

`pnpm dev` signs you in as `dev@example.com`, an admin, without Cloudflare Access (dev sign-in only works on `localhost`). To use another address, create `.dev.vars` with `DEV_USER_EMAIL=you@example.com` and `ADMIN_EMAILS=you@example.com`. Open <http://localhost:5173/admin> to add a domain and a mailbox, or use the admin API:

```bash
curl -X POST localhost:5173/api/admin/domains   -H 'content-type: application/json' -d '{"domain":"example.com"}'
curl -X POST localhost:5173/api/admin/mailboxes -H 'content-type: application/json' \
  -d '{"address":"hello@example.com","displayName":"Hello"}'
```

Sending is **simulated** in local dev: nothing leaves your machine, and wrangler logs each message and writes its parts under `.wrangler/tmp/email/`. To send real mail from `pnpm dev`, add `"remote": true` to the `send_email` binding in `wrangler.jsonc` (the sending domain must be onboarded to Email Service).

Checks:

```bash
pnpm run check:isolation  # only one domain, one remote, no other repositories
pnpm run check:version    # package.json, shared/version.ts and the CHANGELOG heading agree
pnpm run lint             # oxlint; warnings fail
pnpm test                 # unit and integration tests in workerd
pnpm run typecheck
pnpm run build
pnpm run check:build      # removes local secrets from build/ and fails if one remains
pnpm run setup:queues     # creates the delivery-events queue and DLQ (deploy runs this)
pnpm run build:demo       # the static GitHub Pages demo must still build
pnpm exec playwright install chromium   # once
pnpm test:e2e             # end-to-end, against its own `pnpm dev` on port 5180
```

CI runs all of these, including the end-to-end suite, on every push and pull request.

## Releases

Version 1.0.0 is the first supported release line. A release is a `v<version>`
tag on `main`. The tag, `package.json`, `shared/version.ts` and the newest
`CHANGELOG.md` heading must agree, and `pnpm run check:version` enforces that.

To publish:

1. Move the `CHANGELOG.md` entries under `## [<version>] - <date>`.
2. Set the same version in `package.json` and `shared/version.ts`.
3. Run the full checks.
4. Tag the commit `v<version>` and push the tag.

The `Release` workflow checks that the tag is on `main`, runs the full suite,
copies the matching `CHANGELOG.md` section and creates the GitHub release with
the repository `GITHUB_TOKEN`. It adds no secret and no new host. See
[Release 1.0](release-1.0.md) for the checklist and rollback runbook.

The end-to-end tests keep their data in `.wrangler/e2e-state` and create a fresh mailbox per test, so they never touch your dev mail. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to use a Chromium you already have. The AI Assistant tests talk to a scripted, OpenAI-compatible fake provider that the test run starts on port 5181 (`e2e/fake-llm.ts`), so they need no key. The dev server they start has no remote bindings, so they don't need a Cloudflare login either (Workers AI isn't available there).

## Adding an extension

An extension is a folder plus a few registry entries. The types enforce the
entries: a new ID in `EXTENSIONS` doesn't compile until the server, client and
demo registries know it.

1. `shared/extensions.ts` — add `id`, `name` and `description` to `EXTENSIONS`.
   `ExtensionId` is derived from that object.
2. `extensions/<id>/` — the server side: `routes`, a Hono router mounted at
   `/api/extensions/<id>`, and `status(env, email)`, which takes the stored row
   and the env and returns `{ enabled, ready }`.
3. `extensions/registry.ts` — add both to `SERVERS`. `GET /api/extensions` and
   the route mounting iterate it, in declaration order.
4. `app/components/extensions/registry.ts` — add the launcher icon, its colour
   and the settings component (load it with `lazy()` so it stays out of the
   initial bundle). `ExtensionHost` opens whichever settings the launcher picks,
   so `mailbox.tsx` never changes.
5. Optionally give it surfaces in the same entry, which the host renders in
   launcher order and only while the extension is on and ready:
   - `composer` — a footer button plus a panel above the editor
     (`ComposerAction`; e.g. AI's "Help me write").
   - `thread` — a header button plus a panel above the conversation
     (`ThreadAction`; e.g. AI's "Summarise").
   - `page` — its own page at `/mail/:mailboxId/ext/<id>`, linked from the
     sidebar. `app/routes/extension-page.tsx` serves it; the component receives
     `MailboxContext` as props.
   - `sidebar` — a panel at the bottom of the sidebar (`SidebarPanel`; e.g.
     Calendar's mini month). It receives `collapsed`, so it can stay out of the
     way when the sidebar shows icons only.

   Draft fields the core composer saves (like tracking's `trackOpens` switch)
   stay in the composer: those are part of the draft, not an add-on surface.
   The one thing an extension can't get from its routes is the moment a send
   succeeds: subscribe to `onDraftSent` / `onDraftUnsent` in
   `app/components/extensions/events.ts` when a panel needs to act on it.
6. Gate anything you render yourself with `useExtensionReady("<id>")` (or
   `useReadyExtensions()` for a set) and add your API client hooks to
   `app/lib/extensions.ts`. Settings live per user in
   `user_extensions.settings` (JSON, via `RegistryDO.saveUserExtension`); a
   per-user secret goes in the row's `secret` column, and `ready` reports
   whether the server has what the extension needs.
7. `app/demo/server.ts` — the static demo answers `/extensions` from its own
   `Record<ExtensionId, …>`, so it needs a status for the new ID too.

Extensions are off until the user turns them on, user-scoped, and may not add
another domain or host.

## Demo (GitHub Pages)

`pnpm build:demo` builds the interface as a static single-page app into `build/client/`. It has no Worker behind it: `app/demo/` answers every `/api` request in the browser from invented mail (`app/demo/seed.ts`), stands in for the live-update WebSocket, and gives canned, offline answers for the AI Assistant. It makes no network requests to any API. Sending, labels, snooze, filters, search and the admin page all work in memory and reset on reload. Sent mail gets a simulated reply, and a couple of messages "arrive" while the page is open, to show live updates.

`pnpm dev:demo` runs the same thing locally. The `Demo (GitHub Pages)` workflow publishes it on every push to `main`. It builds for `/<repo name>/`; set `DEMO_BASE` to build for another path. Under the repository's **Settings → Pages**, set **Source** to **GitHub Actions**. Real builds (`pnpm build`) leave the demo code out.
