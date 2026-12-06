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
