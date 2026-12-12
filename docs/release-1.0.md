# Release 1.0

This page is the runbook for the 1.0 release and for upgrades inside the 1.x
line. Use invented data for every drill. Never test a restore against a
production mailbox.

The 1.0 code, notes and documents are complete. The remaining work is on a real
deployment: queue setup, a one-click deploy, a restore drill, an access review
and a cost review.

## Release checklist

1. Confirm `main` is green: isolation, version, lint, typecheck, unit tests,
   production build, build guard, demo build and end-to-end tests.
2. Confirm the newest CHANGELOG heading is `## [1.0.0] - 2026-12-11`, and that it
   carries the advisory anchor `<a name="cfw-mailbox:security"></a>`. Keep the
   anchor only for a security fix or a mail-loss fix.
3. Confirm `1.0.0` in `package.json` and `shared/version.ts`, and run
   `pnpm run check:version`.
4. Confirm the docs match the build: [Deploying](deploying.md#delivery-events),
   [Development](development.md#releases), [MCP](mcp.md) and the API route table.
5. Run the full check set locally.
6. Commit any remaining change. Do not add an AI co-author.
7. Tag the commit on `main` as `v1.0.0` and push the tag.
8. Watch the `Release` workflow. It checks that the tag is on `main`, runs the
   full suite and publishes the matching CHANGELOG section.
9. Run the smoke checklist below on a real deployment.
10. Announce the release and the upgrade path.

The tag, `package.json`, `shared/version.ts` and the newest CHANGELOG heading
must agree. `pnpm run check:version` fails the release if they do not.

## What 1.0 completes

These items are in the code and documented. They do not need a new decision,
only the checks below.

- **Version and notes.** `1.0.0` in `package.json` and `shared/version.ts`, the
  `## [1.0.0]` section in [CHANGELOG.md](../CHANGELOG.md), and the version
  guard in CI and the release workflow.
- **Provider delivery events.** The Queue consumer, the registry
  `provider_messages` map, the `deferred` mapping, dedupe by provider event ID
  and the 30-day mapping retention. Setup is in
  [Delivery events](deploying.md#delivery-events).
- **Raw sent copy.** A sent message stores a rebuilt raw MIME copy for
  **Show original** and raw download. `/eml` remains the fallback for older
  sent mail.
- **First-run checklist.** `/admin` opens with a Setup section for Access, the
  administrator list, encryption, R2, the queue, the first domain and mailbox,
  and real receiving and sending. With the events token it confirms the queue in
  the account, and it checks every mailbox for activity. It reports
  configuration and activity only.
- **Administrators and people.** Registry admins (migration v14) with
  `ADMIN_EMAILS` as the bootstrap, the admin **People** list, owner member
  management, the last-owner guard and mailbox display-name editing.
- **Per-person writing identity.** Mailbox migration v31 adds `user_identity`.
  Signature, default From and alias identities are per user, with mailbox
  settings as the fallback.
- **Integrity fixes.** `Authentication-Results` authserv-id trust, content-hash
  dedupe, webhook pruning that keeps pending rows, approval binding inside the
  send transaction, DSN recipient checks, the internal import body limit, the
  snapshot rowid cutoff and the 64 MB ZIP cap.
- **Interface fixes.** Unified inbox context and refresh, draft conflict
  recovery, the settings unsaved guard, compose focus handling, dialog prompts,
  read/unread and bulk undo, mobile search options, reduced motion and the 404
  link.
- **Operations.** The release workflow, Dependabot, CodeQL, `pnpm audit --prod`
  in CI and the build-secret guard.
- **Documents.** [Privacy](../PRIVACY.md), [Contributing](../CONTRIBUTING.md),
  [Support](../SUPPORT.md) and the 1.0 compatibility and out-of-scope lists.

## Still needs a real deployment check

Do these on a staging deployment before you announce 1.0. Record the result of
each one.

- **Queue setup.** Confirm `cfw-mailbox-email-events` and
  `cfw-mailbox-email-events-dlq` exist. `pnpm run deploy` and the Deploy button
  create them; `pnpm run setup:queues` does it by hand. Set `EVENTS_SETUP_TOKEN`
  and `CLOUDFLARE_ACCOUNT_ID` and use **Manage mailboxes → Delivery events →
  Subscribe sending domains**, or subscribe in the dashboard. Send a message and
  confirm the ledger shows **Delivered**. Confirm a bounce or a complaint arrives
  when you can produce one. Confirm no message sits in the dead-letter queue.
- **One-click deploy.** Run the button on a fresh account and follow the
  checklist below. The button forks, creates R2 and the Durable Objects, and
  prompts for the secrets.
- **Restore drill.** Follow [Backup and restore drill](#backup-and-restore-drill)
  on staging. Confirm the snapshot returns missing mail, keeps newer mail and
  does not reset the read, star or label state of messages that already exist.
- **Access review.** Confirm one hostname, Access on every route, a Bypass
  policy for `/t/*` and `/c/*` only, and the intended `ADMIN_EMAILS` and
  registry admins. Remove people and tokens that no longer need access.
- **Cost review.** Check [Plans and cost](deploying.md#plans-and-cost) against
  the account's real usage: Workers Paid for sends to arbitrary recipients, R2
  storage and operations, Durable Objects, Access seats and queue operations.

## Upgrade runbook

### Before the upgrade

1. Read the target `CHANGELOG.md` and this page.
2. Export the directory from *Manage mailboxes* → **Backup and restore**.
3. Take a mailbox snapshot or run **Back up now** for each mailbox that matters,
   and download one off-site copy.
4. Record the running version from `GET /api/health`.
5. Confirm the escrow copy of `ENCRYPTION_KEY` and `TRACKING_SECRET` opens.
6. Confirm the Cloudflare queue and the Email Service event subscription exist if
   the release uses delivery events.

### Upgrade

1. Sync the fork to the release tag or `main`.
2. Run `pnpm install --frozen-lockfile`.
3. Run the full check set.
4. Deploy the code and `wrangler.jsonc` together. A new Durable Object class or
   binding fails at deploy time if you take only one.
5. Watch the first requests and the Worker logs.

Database changes are forward-only. They apply the first time each Durable
Object is used, so there is no separate migration command.

### After the upgrade

1. `GET /api/health` reports the new version.
2. Sign in through Access and open a mailbox.
3. Send a test message to an address you control and confirm it appears in Sent
   with a delivery status.
4. Receive a test message and confirm it reaches the Inbox.
5. Open Advanced → **Update**; it shows 1.0.0 and no newer final release.
6. Run one API or MCP call if the deployment uses them.
7. Send a webhook test if the deployment has an endpoint.
8. Take a fresh snapshot.

### Rollback

A migration that has run cannot be undone, and a downgrade is not supported.
Use this order:

1. Stop writes: put the Worker behind a maintenance page or disable Access for
   non-admins.
2. Redeploy the previous release **only** if its schema version matches the
   current database. When in doubt, do not.
3. Restore the affected mailboxes from the newest good snapshot. A restore is a
   merge: it adds missing mail and does not delete newer mail.
4. Restore the directory from the JSON backup if the registry is wrong. A
   directory restore also merges.
5. If the database is corrupt, use Durable Object point-in-time recovery as a
   last resort. It restores SQLite rows only, not R2 objects.
6. Rotate API tokens and webhook secrets if you suspect exposure.
7. Record what happened in the activity log and the incident notes.

## Backup and restore drill

Run this drill once per quarter, and before a major upgrade. Use a staging
deployment with invented mail.

1. Create a domain and a mailbox on `example.test`.
2. Send and receive five messages with labels, stars, a contact and a filter.
3. Export the directory JSON.
4. Take a snapshot and download its ZIP.
5. Delete one message, add a label to another, and mark a third unread.
6. Restore the snapshot. Confirm the deleted message returns with its labels.
   Confirm the message you labelled keeps the newer label and the one you marked
   unread stays unread: a restore is additive and must not rewind their state.
7. Restore the directory into a fresh staging deployment with a dry run first.
   Confirm the counts and that no existing row is overwritten.
8. Open the ZIP. Confirm `manifest.json` and `messages.mbox` are present and
   readable.
9. Record the date, the release, the result and any gap.
10. Delete the drill data.

Use an external message for the one you delete in step 5. A message you send to
yourself has the same Message-ID in Sent and Inbox, so deleting one copy and
restoring skips it as a duplicate: the other copy still holds that Message-ID.

Success means: no lost mail, no duplicate mail, labels and settings restored,
and the operator can explain every difference.

## Key escrow

Keep these values outside the deployment, in a password manager with access
limited to operators. Never commit them and never paste them into an issue.

| Value | Why it matters | If it is lost |
|---|---|---|
| `ENCRYPTION_KEY` | Decrypts saved AI provider keys and webhook secrets | Saved keys and webhook secrets are unreadable; users re-enter AI keys and operators rotate webhook secrets |
| `TRACKING_SECRET` | Signs open pixels and click links | Old tracked links stop verifying; set a new secret and accept that old tracking fails |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | Verify Cloudflare Access tokens | Sign-in fails until the values are set again |
| `ADMIN_EMAILS` | Bootstrap administrators | Keep a second admin in the registry, or set the variable again |
| Directory JSON backup | Domains, mailboxes, members, aliases and webhooks | Rebuild the directory by hand |
| Mailbox snapshots and mbox exports | The mail itself | The mail is gone |

`ENCRYPTION_KEY` must not change during a restore. A restore of webhook secrets
without the original key leaves those endpoints unable to sign.

## One-click deploy smoke checklist

Use a fresh account or a staging account. Replace addresses with your own.

1. Click **Deploy to Cloudflare** and complete the prompts.
2. Enable one-click Access, then set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`.
3. Set `ADMIN_EMAILS` and a random `ENCRYPTION_KEY`.
4. Open the app, sign in, and confirm an unauthenticated request is refused.
5. Add `example.com` as a domain and `hello@example.com` as a mailbox.
6. Enable Email Routing and point the domain's catch-all at the Worker.
7. Send a message from an outside account to `hello@example.com`; confirm it
   arrives in the Inbox with a body and no broken images.
8. Send a reply from the app to an address you control; confirm it arrives and
   Sent shows **Sent**, then **Delivered** when provider events are subscribed.
9. Confirm `cfw-mailbox-email-events` and `cfw-mailbox-email-events-dlq` exist
   (the deploy creates them), and subscribe the sending domain. Send again and
   confirm the delivery event reaches the ledger.
10. Create an API token with `mail:read`. Call `/api/me` and `/mcp` with it.
11. Create a webhook endpoint and use **Send test**; confirm a `2xx`.
12. Take a snapshot, download it and restore it into a test mailbox.
13. Install the app on a phone and send a test notification.
14. Set `UPDATE_CHECK=off`, reload Advanced → **Update**, and confirm no GitHub
    request is made.

Record the result for each step. A failed step blocks the release.

## Out of scope for 1.0

These are deliberate gaps. Do not promise them in release notes.

- IMAP, SMTP and JMAP access. Use mbox or `.eml` export and import instead.
- PGP and S/MIME encryption or signing.
- CardDAV and CalDAV sync. Contacts move by vCard, and calendar events stay in
  the deployment.
- Localization and translated interfaces. The interface is English only.
