# Release 1.0

This page is the runbook for the 1.0 release and for upgrades inside the 1.x
line. Use invented data for every drill. Never test a restore against a
production mailbox.

## Release checklist

1. Confirm `main` is green: isolation, version, lint, typecheck, unit tests,
   production build, build guard, demo build and end-to-end tests.
2. Move the release notes under `## [1.0.0] - 2026-12-11` in
   [CHANGELOG.md](../CHANGELOG.md). Keep the advisory anchor
   `<a name="cfw-mailbox:security"></a>` only for a security fix or a mail-loss
   fix.
3. Set `1.0.0` in `package.json` and `shared/version.ts`.
4. Confirm the docs match the build: [Deploying](deploying.md#delivery-events),
   [Development](development.md#releases), [MCP](mcp.md) and the API route table.
5. Run the full check set locally.
6. Commit the version and notes. Do not add an AI co-author.
7. Tag the commit on `main` as `v1.0.0` and push the tag.
8. Watch the `Release` workflow. It checks that the tag is on `main`, runs the
   full suite and publishes the matching CHANGELOG section.
9. Run the smoke checklist below on a real deployment.
10. Announce the release and the upgrade path.

The tag, `package.json`, `shared/version.ts` and the newest CHANGELOG heading
must agree. `pnpm run check:version` fails the release if they do not.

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
5. Delete one message and change one label.
6. Restore the snapshot. Confirm the deleted message returns and the label is
   back.
7. Restore the directory into a fresh staging deployment with a dry run first.
   Confirm the counts and that no existing row is overwritten.
8. Open the ZIP. Confirm `manifest.json` and `messages.mbox` are present and
   readable.
9. Record the date, the release, the result and any gap.
10. Delete the drill data.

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
9. Create the `cfw-mailbox-email-events` queue and subscribe the sending domain.
   Send again and confirm the delivery event reaches the ledger.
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
