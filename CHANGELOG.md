# Changelog

Every release is tagged `v<version>`, and the tag matches `package.json` and
`shared/version.ts`. Advanced → **Update** compares the running build with the
latest release here, so this file is where to say what changed.

To publish an **advisory** — a security fix, or a bug that could lose mail —
put `<a name="cfw-mailbox:security"></a>` anywhere in the release body. GitHub
strips HTML comments from rendered release notes, so the invisible anchor is
what survives into the release feed; the panel looks for `cfw-mailbox:security`
in it. The dot beside Advanced turns red and the panel calls it a security
update. Use it sparingly: an advisory is the reason someone updates on a Sunday.

## [1.0.0] - 2026-12-11

<a name="cfw-mailbox:security"></a>

1.0 is the first supported release. It adds provider delivery events, a writing
identity for each person, registry-backed administrators and a People directory,
and closes the integrity gaps found during the release review.

### Delivery and sending

- **Provider delivery events.** The Worker consumes Cloudflare Email Service
  events from a Queue. `delivered`, `bounced`, `failed`, `rejected` and
  `complained` update the delivery ledger, and `deferred` is recorded as a
  temporary bounce. Each event names only the provider Message-ID, so the
  registry's `provider_messages` map resolves it to the mailbox and message. The
  map keeps a row for 30 days, and delivery events are pruned after 180 days.
  `pnpm run deploy` creates the queue and the dead-letter queue before it
  deploys, and the Deploy button provisions them too. `pnpm run setup:queues`
  does it by hand and is safe to re-run
  ([Deploying](docs/deploying.md#delivery-events)).
- **Automatic event subscriptions.** When `EVENTS_SETUP_TOKEN` (Queues Write and
  Zone Read) and `CLOUDFLARE_ACCOUNT_ID` are set, **Manage mailboxes → Delivery
  events** creates one Email Service subscription per sending domain. It finds
  the parent zone for a sending subdomain, enables a disabled subscription and
  adds missing events. Deleting a domain removes its subscription. Without the
  secrets the button stays disabled and the dashboard remains the fallback.
- **Raw sent copy.** A sent message now keeps a rebuilt raw MIME copy for
  **Show original** and raw download. Email Service does not return the message
  it built, so the Worker rebuilds it from what it sent. Sent mail from an
  older version may still have no raw copy; use `/eml` instead.
- **Attachment downloads count as engagement.** When a member downloads an
  attachment from a sent message, the ledger records one
  `attachment_downloaded` event with the `download` source. Repeat downloads do
  not add rows.

### People and permissions

- **Per-person writing identity.** The signature, default From and alias
  identities now belong to each person, not to the shared mailbox. Settings
  shows your own values. A person without a row falls back to the mailbox
  settings, so existing mailboxes keep their current behaviour. All other
  settings stay shared.
- **Registry-backed administrators.** A new `admins` table holds extra
  administrators. `ADMIN_EMAILS` remains the bootstrap and the app cannot revoke
  it. Administrators are global: they manage every domain, mailbox and member.
- **People directory.** `/admin` gains a **People** section. It lists everyone
  with a mailbox role, an administrator entry, an API token or personal
  settings. An administrator can grant or revoke administrator access there. An
  `ADMIN_EMAILS` entry carries a label and no revoke button. The list refreshes
  when a mailbox member changes.
- **Owner member management.** A mailbox owner adds, changes and removes members
  in Settings → **People with access**. The last owner cannot be removed or
  demoted; the API answers `409`.
- **Mailbox display names.** *Manage mailboxes* can rename a mailbox. The new
  name is used on mail sent from it and in the mailbox list.

### Security and integrity

- **`Authentication-Results` is trusted only from the receiving server.** The
  spam check reads the verdict from the header whose authserv-id matches
  Cloudflare's. A sender's own `Authentication-Results` header no longer
  affects the decision.
- **Content-hash dedupe.** A repeated Message-ID now needs the same content hash
  to count as a redelivery. A distinct message that reuses a Message-ID is
  stored. Imports stay Message-ID-deduplicated.
- **The webhook backlog cannot drop work.** Pruning keeps only settled rows. A
  pending backlog above 1,000 rows is marked `failed` with a visible reason,
  never deleted.
- **An approval is bound inside the send transaction.** The approver's draft
  version and attachment IDs are checked again in the transaction that moves
  the draft to the Outbox. A save that interleaves cannot substitute content.
- **A delivery report must name a recipient of the message.** Only an address
  this mailbox sent to can change the outcome. A report with no recipient
  applies only when the message had one recipient.
- **The internal import endpoint reads a real body.** `/internal/import`
  enforces a 30 MB cap by reading the body once, so a chunked request with no
  length cannot exceed it.
- **A snapshot has a rowid cutoff.** A snapshot covers messages at or below the
  newest rowid when it starts. Mail that arrives during the write does not land
  half-in.
- **The import ZIP cap is 64 MB.** It was 100 MB, which left too little memory
  for inflation inside a Worker.
- **Each mailbox has a soft R2 budget.** Settings shows message bytes against
  50 GB and warns when the share is high. Nothing is refused at that size. The
  hard stop remains the Durable Object database limit.
- **Administrator checks wait for the answer.** Token revocation now awaits the
  admin guard, so a revocation cannot race a request that still acts as an
  administrator.
- **Webhooks follow the creator's current role.** A webhook created by a person
  who later loses access to a mailbox stops delivering that mailbox's events.
- **Event streams close with access.** `/api/events` re-checks live sockets on a
  timer, closes revoked tokens, and leases at most 3 streams per identity.
- **Authorless forwarding is denied.** A filter cannot forward mail out when the
  sender cannot be authenticated, and legacy rules that did so stop.
- **MCP and import actions are audited.** The activity log records MCP tool
  calls and import changes, and collapses a refusal flood to one row per actor
  and route class.
- **A delivery report needs the author's domain.** A report changes a send only
  when DMARC passes and the reported recipient is on the author's domain.
- **Vacation replies need authentication.** A reply goes only to a
  DMARC-authenticated header `From`, never to the envelope sender.
- **Contradictory authentication fails closed.** A message whose auth verdicts
  disagree is treated as a failure.
- **A missing stored hash is unknown.** Dedupe no longer treats a missing hash
  as a match.
- **The Screener trusts authentication, not the address.** Self-addresses,
  aliases, local mailboxes and `no-reply` senders no longer bypass it without a
  DMARC pass. Delivery reports still skip it. Mixed threads stay visible.
- **Repeat clicks collapse.** A second click on the same link does not add a
  row, and the click ledger is capped.
- **Calendar parsing is bounded.** TZID resolution and the invite reader have
  limits, so a crafted `.ics` cannot exhaust the Worker.
- **Sign-out clears this device.** Sign-out deletes saved offline mail, the
  cached owner and the Web Push subscription, and cached mail is pruned by
  owner.
- **AI chat history is bounded.** A forwarded chat carries at most 24,000
  characters of history and makes at most 4 model calls.
- **MCP sends charge the send budget.** Every send tool call counts against
  `HEAVY_LIMITER`, so a JSON-RPC batch cannot bypass it.

### Interface

- **The unified inbox keeps context and updates.** A conversation opened from
  **All mailboxes** returns there with its folder and search intact. The page
  refreshes while it is visible.
- **A draft conflict can be recovered.** The composer says **Draft changed
  elsewhere** and offers **Resolve**: keep this copy, or load the newer one.
- **Settings warns about unsaved changes.** Leaving a tab with edits asks first.
- **Compose is a real modal.** Focus stays inside, the window sets `aria-modal`,
  and focus returns where it was. A minimized window does not hold focus.
- **Prompts are dialogs.** Insert link, send without a subject or text, and the
  other prompts no longer use `window.prompt` or `window.confirm`.
- **Read/unread and bulk changes have undo.** Marking conversations read or
  unread shows a toast with **Undo**. Bulk label changes return the server's
  change records, so undo restores the previous labels.
- **Search options work on a phone.** The options panel opens on small screens
  instead of hiding.
- **Inline images and layout.** The composer inserts an image as a `cid:` part,
  aligns paragraphs, and indents them. Inline parts are sent as
  `multipart/related`, so clients resolve the image next to the HTML.
- **Calendar recurrence and `.ics` import/export.** An invitation file can hold
  several events. A basic `RRULE` expands at most 20 occurrences, and a
  cancelled exception is marked. The card shows the first occurrence, a
  **Repeats** label and the next few. The Calendar page imports and exports
  `.ics` files and merges imported events by UID. The calendar model has no
  recurrence field, so saving an invitation stores its first occurrence.
- **More MCP tools.** AI clients can list contacts and groups, create labels,
  list and create filters, list and read attachments, attach base64 bytes to a
  draft, and read a message's raw source. Each tool follows the same scopes,
  mailbox limits and approval rules as the HTTP API.
- **Per-device notification choices.** Each browser chooses which of the five
  push events it wants: new mail, snooze, assignment, mention and approval.
- **Reduced motion is respected.** Transitions and animations stop when the
  system asks for reduced motion.
- **Account page and sign-out.** The avatar menu opens **Account**, which shows
  your email, administrator status and mailbox roles, and offers **Sign out**
  through Cloudflare Access.
- **A 404 page links back.** A missing page offers a link to the mailbox.

### Operations and docs

- **Operations view.** `/admin` shows the readiness checks and a bounded view of
  failed or running backups, imports, webhook deliveries and queued or failed
  sends. It never scans an unbounded number of mailboxes.
- **First-run setup checklist.** `/admin` opens with a checklist for Access, the
  administrator list, the encryption key, R2, the queue, the first domain and
  mailbox, and real receiving and sending. When the events token is set it asks
  the account whether the queue exists, and it checks every mailbox for activity.
  It reports only configuration and activity, never a secret.
- **Request IDs and structured errors.** Every API response carries
  `X-Request-Id`. An error writes one JSON line with the method, path, status and
  request ID, never the mail body or a secret.
- **Release workflow.** A `v*` tag on `main` runs the full check set and
  publishes the matching CHANGELOG section as the GitHub release.
- **Dependabot** keeps npm packages and GitHub Actions current each week, and
  **CodeQL** analyzes JavaScript and TypeScript on every push, pull request and
  a weekly schedule.
- **CI audits production dependencies** with `pnpm audit --prod`.
- **A build-secret guard** removes known secret files from the build and fails
  if one remains, so a deploy cannot upload `.dev.vars` or a key.
- **New documents:** [Privacy](PRIVACY.md), [Contributing](CONTRIBUTING.md) and
  [Support](SUPPORT.md), plus issue and pull-request templates.
- **1.0 compatibility.** Within 1.x the HTTP API, MCP tools and stored data keep
  their shape. README and [Release 1.0](docs/release-1.0.md) list the out-of-scope
  gaps: IMAP, SMTP, JMAP, PGP, S/MIME, CardDAV, CalDAV and localization.

### Note

- Mailbox migrations run through **v33**, and the registry through **v17**.
  Upgrading applies them on first use; there is no manual step.
- Queue setup is optional. Without it the app still records its own sends,
  inbound reports, opens, clicks and attachment downloads, but it does not hear
  the provider's terminal events.
- `ADMIN_EMAILS` remains the bootstrap administrator list. The app cannot
  revoke it.
- Delivery is at least once. A crash after Email Service accepts a message but
  before the `SENT` commit can resend it. Email Service has no idempotency key
  for `send()`.

## [0.4.0] - 2026-12-06

<a name="cfw-mailbox:security"></a>

The first release since 0.3.0 turns a single mailbox into a shared one, adds
personal writing identities and meeting invitations, and closes the gaps around
old mail, backups and bulk sending.

### Team mail

- **Triage.** A conversation has one owner. Assign it from its header; the
  assignee's initial shows in the list, **Assigned to me** collects your work,
  and `assigned:me`, `assigned:none`, `assigned:any` and `assigned:<address>`
  search it. Viewers can't be assigned, and removing a member returns their
  conversations to the pool.
- **Internal notes.** Plain-text notes carry their author and time. Owners and
  members can read and write them; viewers can't see them. Notes are not mail:
  they are never searched, exported or snapshotted.
- **Notifications and @mentions.** Assignment and mentions in notes reach only
  the people named, with the note's first line in the push. Mention metadata is
  stored separately, so editing the text can't change who was told.
- **Filter routing.** A filter can assign matching mail, but only when nobody
  owns the conversation yet. The first matching rule that names someone wins;
  screened mail is assigned silently.
- **Retention.** Settings → General → Storage can archive old conversations or
  move them to Trash by age, with a preview of counts, bytes and sample
  subjects and a **Clean up now** pass. Active threads, snoozed mail, drafts,
  Trash, Spam and the Screener are left alone; starred conversations can be
  exempt.

### Writing and sending

- **Per-alias identities.** Each alias can carry its own signature, an explicit
  "no signature", and a Reply-To, plus a default From for new messages and
  forwards. Replies still answer from the address they arrived at, and removing
  an alias forgets its identity.
- **Calendar invitations.** A `.ics` attachment shows an invitation card with
  the local date and time, timezones and daylight saving, location, organizer
  and note. **Add to Calendar** saves the event with its UID so it isn't
  duplicated. **Accept**, **Maybe** and **Decline** open a normal reply with a
  `METHOD:REPLY` iCalendar file attached.
- **Compose safeguards.** Sending a message that mentions an attachment but has
  none asks first. The Send arrow also offers **Send and archive**.
- **Contact groups.** Contacts → Groups holds mailing lists that can be typed
  into a recipient box or emailed in one click. Members become ordinary chips,
  so the 50-recipient limit still applies. vCard `CATEGORIES` round-trips
  groups.
- **Mail merge.** Send the current subject and body to a group or pasted list,
  personalized with `{{name}}`, `{{first}}`, `{{email}}` and `{{company}}`.
  Five copies go out at once, then five about every 30 seconds; Scheduled shows
  the running total and **Stop remaining** cancels what hasn't gone.
- **Nested labels.** `Work/Clients` sits under `Work`, with rolled-up counts,
  automatic parents, subtree rename and delete, and full-path `label:` search.
- **Filter management.** Edit, pause and reorder saved filters. Rules run in the
  order shown; a paused rule keeps its place but never matches, and assignment
  still goes to the first matching rule that names someone.

### Running the mailbox

- **Mailbox snapshots and restore.** Each mailbox keeps scheduled point-in-time
  snapshots (03:00 UTC by default), with **Back up now** on demand. A snapshot
  is a manifest plus an mbox covering messages, labels, filters, blocked
  senders, contacts, groups and settings. **Restore** merges missing mail back
  without deleting newer mail, remaps filter labels, and runs as an import job
  with the usual progress, pause, resume and cancel. It downloads as a ZIP for
  off-site storage.
- **Configurable schedule.** Advanced → Backups sets whether automatic snapshots
  run, the UTC hour, and how many successful snapshots to keep. The Worker wakes
  hourly and only the chosen hour takes snapshots.
- **Complete audit log.** Settings, labels, filters, imports, exports,
  downloads, webhook tests and retries, snapshot creation/download/deletion,
  restores, and refused or failed admin actions are recorded, filtered and
  exportable as CSV or JSON.
- **Storage report.** Settings shows message, database and snapshot bytes, and
  the HTTP API exposes mailbox usage and recent merges.

### Fixed

- **Token scopes now cover what they say.** Changing mailbox settings, the
  agent-send approval policy or a filter's outbound forwarding needs
  `mailboxes:manage`; the ordinary `mail:organize` grant no longer reaches it.
  Webhook endpoints are limited to the mailboxes a token can open, and a
  limited token cannot create an all-mailboxes endpoint.
- **An approval is bound to what was reviewed.** The held draft's addresses,
  subject, body, tracking choice and attachments are digested when approval is
  requested, so a token that rewrites the draft afterwards gets `409` instead of
  having the substituted message sent.
- **Losing access stops the mail it authorised.** Removing a member or making
  them a viewer pauses filters they authored and clears their outbound
  forwarding, and a queued send re-checks the From alias when it is delivered.
- **Imports are bounded by real bytes.** A ZIP entry is inflated into a buffer
  capped at the per-message limit, and a completed upload is measured in R2, so
  a client cannot claim a small file and store or expand far more. An upload
  left unfinished for a day is cancelled.
- **Small inputs cannot cost the mailbox its CPU or send budget.** Tracked-link
  rewriting is linear in the body size, a delivery report updates at most 100
  outcomes, a vacation responder sends at most 20 replies an hour, a mail merge
  charges the heavy send budget, and no mailbox can have more than 5,000 copies
  waiting across running merges.
- **Integrity fixes.** Delivery reports only affect mail this mailbox sent, the
  Screener ignores sender-written machine headers while mixed conversations stay
  visible, and stored audit details are always valid JSON.

### Deliberate limits

- Triage appears only when more than one person can open the mailbox; assignment
  and notes are live data and aren't part of an mbox export or snapshot.
- Retention moves mail to Trash rather than erasing it, uses ages from 30 days to
  10 years, and drains large mailboxes in batches.
- Alias display names come from *Manage mailboxes*; signatures are applied by
  the composer, so mail created directly through the API doesn't get one.
- Only the first `VEVENT` in an invitation is read; recurring series and
  exceptions aren't expanded, and nothing is sent until you press Send.
- Nested labels stop at three levels.
- Mail merge sends no attachments and has no start time; the composer draft is
  discarded once it begins, and only running merges are shown in the app.
- Snapshots omit unsent drafts and the outbox. Restore never deletes newer mail,
  and Durable Object point-in-time recovery restores SQLite rows only, not the R2
  objects that hold raw messages and attachments.

### Note

- Mailbox migrations run through **v29**, and the registry through **v12**.
  Upgrading from 0.3.0 applies them on first use; there is no manual step.

## [0.3.0] - 2026-12-05

This release closes the gaps that mattered in daily use and in administration:
deleting a mailbox really erases it, long conversations stay bounded, a retried
send cannot go twice, and one screen can read every mailbox. It also gives
administrators an audit trail, domain health, and a directory backup.

### Added

- **Deleted mailboxes are erased.** Removing a mailbox leaves a registry
  tombstone, and the alarm deletes its Durable Object database and every R2
  object under `mailboxes/<id>/` and `imports/<id>/`. Failed attempts retry with
  capped backoff, so a transient error cannot strand a deleted mailbox's mail.
- **Empty Trash and Spam**, and **Select all N in folder** for archive, trash,
  read/unread, labels and the other bulk actions. Folder-wide actions are
  intentionally not undoable; per-page selections still are.
- **Push notifications for snoozes and approvals**, plus an
  `approval.requested` webhook event keyed by the approval ID. A click opens the
  conversation, Inbox or Approvals.
- **Idempotency keys** for `POST /drafts/:id/send` (`Idempotency-Key`) and the
  MCP `send_draft`/`send_email` tools (`idempotencyKey`). A retry replays the
  first answer; a failed send releases the key.
- **Draft versions.** Every save bumps a version, and a stale tab gets `409`
  instead of overwriting another window; the composer says **Draft changed
  elsewhere**.
- **Bounded thread reads.** A conversation returns its newest 50 messages and an
  `earlierCursor`; the reader has **Load earlier messages**, and `get_thread`
  accepts the cursor. Attachments load only for the page.
- **Audit log** for domains, mailboxes, aliases, members, tokens and webhooks,
  including the API token used and small non-secret details. The newest 5000
  entries are kept and shown on the admin page.
- **Domain health** on the admin page: mailbox and alias counts, the catch-all,
  and whether mail has actually arrived or been sent. The check is local and
  never queries DNS or a provider.
- **Filters v2**: **forward a copy** to an address, and **never send it to
  Spam**. Forwarding sends the original body and attachments after storage,
  skips local addresses to prevent loops, and cannot fail delivery. Never-spam
  lifts authentication failures but never an explicit block.
- **Per-alias display names**, editable in *Manage mailboxes*. Mail sent from an
  alias uses its name, falling back to the mailbox name; renaming an alias also
  updates drafts that are already saved.
- **Unified inbox and search.** The sidebar's **All inboxes** page shows one
  inbox across every accessible mailbox, with folder browsing, cross-mailbox
  search and correct paging.
- **Backup and restore** for the directory: domains, mailboxes with IDs,
  aliases, members and webhook endpoints. Restore is a validated, non-overwriting
  merge with a dry run, and is recorded in the audit log.

### Changed

- **oxlint** now lints the project with warnings as errors, and CI runs the lint
  and the Playwright end-to-end suite alongside the unit tests.
- **`SECURITY.md`** documents the reporting route through GitHub private
  vulnerability reporting, and the CI token is read-only with concurrency
  limits.
- **Printing** a conversation covers the loaded part of a long thread.

### Fixed

- A draft save that races another window can no longer overwrite it: the version
  guard runs inside the `UPDATE` transaction.
- A long thread no longer loads every body and attachment into one request.
- End-to-end mailbox teardown tolerates a connection reset instead of failing
  the run, and Vitest hooks get the same cold-start budget as tests.

## [0.2.0] - 2026-12-02

Settings moves out of its dialog, the list exports what you select, and
importance is visible wherever the conversation is.

### Added

- **Settings** is a page above **Advanced** in the sidebar instead of a dialog.
  The tab and filter prefill live in the URL, so banners and "Create filter"
  link straight to the right tab. Read-only delegates still get the device-only
  view.
- **Export selected conversations** from the list's **More actions** menu, as
  one mbox or a ZIP with one `.eml` per message. A message's own menu downloads
  its `.eml`. Sent mail is rebuilt like the full export, drafts stay out, and
  the ZIP is streamed, so a large selection is never buffered whole.
- Important conversations show an amber arrow in the list and an **Important**
  chip in the conversation header, and clicking the arrow toggles the label.

### Changed

- The **More actions** menu is wider, so its items stay on one line.

### Fixed

- Clickable controls use a pointer cursor again; Tailwind v4's preflight had
  left buttons with the default cursor.
- `favicon.ico` comes from the app icon instead of the React Router starter
  logo.
- Marking a conversation important no longer shifts its sender, subject and
  body, because the arrow keeps its place in the row.

## [0.1.0] - 2026-12-02

The first tagged release. It adds a version to be behind, and a way to see it.

### Added

- `GET /api/health` reports the running `version`, and Advanced → **Update**
  shows the latest release, its notes and when this build was deployed.
- A dot beside Advanced in the sidebar when a newer release exists, cleared for
  that person once they open the page (whether or not they update). Advisory
  releases get a red dot.
- `UPDATE_CHECK=off` disables the GitHub check and its outbound request.

### Highlights at this tag

- Threaded mail with archive, labels, stars, snooze, search filters, undo and
  keyboard shortcuts; import from mbox, `.eml` and ZIP.
- Many users and domains on one Worker: per-mailbox owners, members and
  read-only viewers, aliases, and a catch-all mailbox per domain.
- Six per-person extensions: AI Assistant, Open Tracking, Templates,
  Follow-ups, Unsubscribe and Calendar.
- Scoped API tokens with send approvals, signed webhooks with delivery logs, and
  a live event stream.
- Analytics for the last 7, 30 or 90 days, and an mbox export for backups.
