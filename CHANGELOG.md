# Changelog

Every release is tagged `v<version>`, and the tag matches `package.json` and
`shared/version.ts`. Advanced → **Update** compares the running build with the
latest release here, so this file is where to say what changed.

To publish an **advisory** — a security fix, or a bug that could lose mail —
put `<!-- cfw-mailbox:security -->` anywhere in the release body. The dot beside
Advanced turns red and the panel calls it a security update. Use it sparingly:
an advisory is the reason someone updates on a Sunday.

## [0.15.0] - 2026-12-06

Filters become something you can manage, not just add and delete.

### Added

- **Edit a filter** without recreating it: change its search, its actions, or
  both. The same form is reused and says **Save filter**.
- **Pause and resume** a rule. A paused filter keeps its place in the list and
  in snapshots, but never matches new mail.
- **Reorder** rules with up and down arrows. The list is numbered, and rules
  run top to bottom; assignment still goes to the first matching rule that
  names someone. A `POST /filters/reorder` with a stale list is refused rather
  than guessing.
- Filter changes are audited (`filter.updated`, `filter.reordered`).

### Note

- Migration v27 adds `filters.enabled` and `filters.position`, putting existing
  rules in their previous creation order. Backup restore keeps paused rules
  paused.

## [0.14.0] - 2026-12-06

One message, many people, still personal.

### Added

- **Mail merge** from the composer's Send menu. Pick a group or paste
  addresses; the current subject and body become the template, with
  `{{name}}`, `{{first}}`, `{{email}}` and `{{company}}` filled in per person.
  The dialog previews the first recipient before anything goes out.
- The first five copies go immediately, then five about every 30 seconds.
  **Scheduled** shows the running merge with its sent total and **Stop
  remaining** cancels what hasn't been handed to Email Service. Copies that
  already went stay in Sent, each in its own conversation.
- Recipient status is per person (pending, sending, sent, failed, cancelled)
  through `GET /mail-merges/:id`; cancelling never removes a sent message.

### Note

- Migration v26 adds `mail_merges` and `mail_merge_recipients`. Each copy
  reuses the ordinary send path, so alias Reply-To, retries and the delivery
  ledger still apply.

## [0.13.0] - 2026-12-06

Labels can hold labels.

### Added

- **Nested labels.** Name one `Work/Clients` and it sits under `Work` in the
  sidebar, indented, with the parent's count including everything beneath it.
  Up to three levels; missing parents are created for you.
- Renaming a parent moves its whole subtree. Removing one removes its nested
  labels too, and the confirmation says how many; conversations are never
  deleted.
- `label:` search takes the full path (`label:Work/Clients`), and imported or
  snapshotted label names with `/` keep their shape.

### Note

- No migration: a nested label is an ordinary row whose name contains `/`.
  Counts gain optional `rollupTotal`/`rollupUnread`; `total`/`unread` stay the
  direct counts.

## [0.12.0] - 2026-12-05

Addressing the same people no longer means typing the same addresses.

### Added

- **Mailing lists under Contacts → Groups.** Give a list a name, add saved
  contacts or type addresses, then email everyone from its row or by typing
  the list's name in To/Cc/Bcc and picking it. Members become ordinary
  recipient chips, so anyone can be removed before sending.
- Group names are remembered when imported as vCard `CATEGORIES`, and the
  export writes them back, so lists move with contacts to and from Google
  Contacts, Apple Contacts and Outlook.
- Mailbox snapshots now include groups; older snapshots still restore.
- A group holds up to 200 members; a message still stops at 50 recipients.

### Note

- Migration v25 adds `contact_groups` and `contact_group_members`. Deleting a
  group removes only the list, never a contact or a message.

## [0.11.0] - 2026-12-05

Small safeguards around writing and sending.

### Added

- **Missing-attachment reminder.** If the subject or the text you wrote says
  there is an attachment ("please find attached", "the enclosure") but the
  message has none, Send asks first. You can attach a file, send anyway, or
  keep editing. Quoted text doesn't count.
- **Send and archive.** The arrow beside Send now offers it: the reply goes
  out and the conversation leaves the Inbox in one step, with the usual
  "Message sent and archived" toast. Scheduled messages are not archived
  early.

## [0.10.0] - 2026-12-05

Meeting invitations now arrive as events, not as a file to download and
import somewhere else.

### Added

- **Invitation cards.** A message carrying a `.ics` invitation shows the
  event above its body: the local date and time (timezones and daylight
  saving included), location, organizer and note. All-day events stay on
  the right day, and recurring or cancelled invitations are marked.
- **Add to Calendar.** One click saves the event to the personal Calendar
  extension, with the invite's UID remembered so clicking again — or opening
  the same invitation later — does not duplicate it. The card links back to
  the calendar day.
- **Accept / Maybe / Decline.** These open a reply to the organizer with a
  proper `METHOD:REPLY` iCalendar file attached, and a short response in the
  body. You can add a note and review it before sending, just like any reply.
- Calendar events may now carry a `uid` from their invitation, and
  `PATCH /api/extensions/calendar` accepts it.
- Demo mail includes an invitation in the Q4 launch conversation.

### Deliberate limits

- Only the first `VEVENT` in a file is read. Recurring invitations add the
  occurrence shown; series and exceptions are not expanded.
- The response is sent from the address the invitation was delivered to
  (or the mailbox's own address), not from an alias chosen afterwards.
- Nothing is sent automatically: the response waits in the composer.

## [0.9.0] - 2026-12-05

Aliases now have their own writing identity, not just a display name.

### Added

- **Per-alias signatures.** Settings → General → Alias identities gives each
  alias its own signature, an explicit "no signature", or the mailbox's
  signature as a fallback. The compose window follows the identity as you
  switch From before writing.
- **Reply-To per alias.** An optional Reply-To address is added to mail sent
  from the alias and shown on the Sent copy beside the recipients.
- **Default From.** New messages and forwards start from the mailbox or one of
  its aliases. Replies still follow the address the message arrived at, so a
  reply to an alias answers from that alias.
- Drafts created without a From use the default identity on the server too, and
  the send path re-reads the alias's Reply-To when the message actually goes
  out.
- Removing an alias forgets its identity and clears it as the default if it was
  one, so a later alias at the same address starts clean.
- `PATCH /api/mailboxes/:id/settings` accepts `aliasIdentities` and
  `defaultFrom`, validating them against the mailbox's real aliases.

### Deliberate limits

- The display name still comes from *Manage mailboxes* (the directory), so
  renaming an alias updates later sends without touching saved drafts.
- Signatures are applied by the composer, as the mailbox signature already was;
  mail created directly through the API does not get one.
- No migration: both settings live in the existing mailbox `settings` table.

## [0.8.0] - 2026-12-05

Mailboxes can now clean themselves up by age, and the Storage panel finally
shows what the snapshots cost.

### Added

- **Retention rules.** Settings → General → Storage can move old conversations
  out of the Inbox and, later, to Trash. The age follows the newest message in
  the conversation, so an active thread is never cut in half; snoozed
  conversations, drafts, Trash, Spam and the Screener are never touched, and
  starred conversations can be exempt. Saving a policy takes effect on the next
  daily pass; **Clean up now** runs one immediately.
- **Preview before it runs.** See how many conversations and messages a policy
  would archive or move to Trash, how much mail that is, and the oldest few
  subjects, without changing anything.
- **Snapshot storage.** The Storage panel now reports how many snapshots the
  mailbox keeps and how many bytes they take in R2, next to the message and
  database sizes.
- Cleanup runs in bounded batches in the background and drains large mailboxes
  over successive passes. Manual runs are recorded as `mailbox.retention` in the
  activity log, and the policy itself is covered by `mailbox.settings`.
- `POST /api/mailboxes/:id/retention/preview` and `/retention/run` expose the
  preview and the manual pass to scripts.

### Deliberate limits

- Ages are 30 days to 10 years. A delete age must be at least as old as the
  archive age.
- Retention moves mail to Trash; it does not erase it. The existing 30-day Trash
  purge does the actual deletion, so a mistaken rule is recoverable.
- A single pass handles up to 2,500 conversations and then re-arms itself a
  minute later for the rest.

## [0.7.0] - 2026-12-05

Filters can now route mail instead of only filing it: a rule can hand a
conversation to the teammate who should answer it.

### Added

- **Assign to** on a filter. Matching mail fills the conversation's owner, but
  only when nobody owns it yet, so a reply never takes work away from the person
  already on it. The first matching rule in creation order wins. The new owner
  gets the same notification as a manual assignment; the ordinary new-mail push
  skips them so one message doesn't buzz twice. Screened mail is assigned
  silently, because the Screener keeps first contact quiet.
- **Test a filter** in Settings → Filters before saving it. It reports how many
  conversations the rule matches now, with up to three subjects, without
  changing anything.
- Applying a new filter to existing mail now also fills unowned conversations;
  it never reassigns an owned one, forwards old mail, or notifies anyone.
- `POST /api/mailboxes/:id/filters/preview` answers the test count for scripts.

### Deliberate limits

- Rules run in the order they were created and can't be reordered yet.
- A filter can route mail to a member, an owner, or the person creating it; a
  read-only viewer can't be assigned conversations.

## [0.6.0] - 2026-12-05

Team triage stops being silent: handing a conversation to someone, or naming
them in a note, now reaches that person.

### Added

- **Assignment notifications.** When a conversation is assigned to somebody
  other than the person doing it, the new owner gets a push notification (and a
  toast in an open tab) that opens the conversation. Re-assigning the same
  person, clearing the assignee, or taking a conversation yourself stays quiet.
- **@mentions in internal notes.** Type `@` in a note to pick a teammate; the
  name is highlighted in the note and the people named are notified, with the
  note's first line in the push. Only owners, members and administrators can be
  mentioned. The mention list is stored with the note, so editing the text later
  cannot change who was told.
- The demo's seeded note now mentions a teammate, so the highlight can be seen
  without an account.

### Deliberate limits

- Assignment and mention notifications follow the browser's existing
  notifications setting for that mailbox; turning notifications off silences
  them too.
- Mentions are note metadata, like notes themselves: not searched, not audited,
  and not part of an mbox export or a mailbox snapshot.

## [0.5.0] - 2026-12-05

A shared mailbox can now be worked as a team: a conversation has one owner, and
the context that isn't mail has somewhere to live.

### Added

- **Team triage.** Assign a conversation to a member from its header. The
  assignee's initial shows in the list, **Assigned to me** in the sidebar
  collects your conversations (and appears in the All inboxes folder menu), and
  `assigned:me`, `assigned:none`, `assigned:any` and `assigned:<address>` find
  them in search. Assigning is refused for read-only viewers; removing a member,
  or making them a viewer, returns their conversations to the unassigned pool.
- **Internal notes.** A conversation can carry plain-text notes with their author
  and time. Owners and members can read and write them; a viewer sees the
  assignee but not the notes. A note can be deleted by its author or a mailbox
  owner. Notes are not mail: they are never searched, exported or restored from a
  snapshot.
- The demo's shared support mailbox starts with one assigned conversation and a
  note, so the whole flow can be tried without an account.

### Deliberate limits

- Team triage appears only when more than one person can open the mailbox.
- Assignment and notes are live data. An mbox export, a `.eml` download or a
  mailbox snapshot carries the mail but not the assignment or the notes.

## [0.4.0] - 2026-12-05

This release closes the operational gaps an administrator feels after an
accident: a mailbox can be brought back to an earlier point in time, and the
activity log now covers the work that changes or leaves a mailbox, not only the
directory around it.

### Added

- **Mailbox snapshots and restore.** Every mailbox gets a scheduled point-in-time
  snapshot (03:00 UTC by default), and **Back up now** in *Manage mailboxes*
  queues one on demand. A snapshot is a manifest plus an mbox and is
  self-contained: messages, labels, colours, filters, blocked senders, saved
  contacts and mailbox settings. **Restore** merges missing mail back without
  deleting newer mail, remaps filter labels and reapplies the manifest; it runs
  as an import job, so progress, pause, resume and cancel work as usual. A
  snapshot downloads as a ZIP for off-site storage, and the docs explain the
  Durable Object point-in-time recovery path and its limits.
- **Configurable backup schedule.** Advanced → Backups sets whether automatic
  snapshots run, the UTC hour they run, and how many successful snapshots each
  mailbox keeps. The Worker checks once an hour and only the selected hour takes
  snapshots; manual backups ignore the schedule.
- **Complete audit coverage.** The activity log now records mailbox settings,
  labels, filters, imports and exports, downloaded messages and attachments,
  webhook tests and delivery retries, snapshot creation/download/deletion,
  mailbox restores, and refused or failed admin requests. The admin page filters
  by action, person, target and date, and exports the filtered log as CSV or
  JSON.

### Changed

- A mailbox snapshot's mbox carries `X-Mailbox-Received-At`, so a restore keeps
  the original arrival time instead of approximating it from the `Date` header.
- `wrangler.jsonc` now wakes the Worker once an hour (`0 * * * *`) so the
  schedule chosen in Advanced can take effect without another deploy. Existing
  installs get it on the next deploy; a manual backup works immediately.

### Deliberate limits

- Restoring merges; it never deletes mail that arrived after the snapshot.
- Snapshots leave out unsent drafts and the outbox.
- Durable Object PITR restores SQLite rows only, not the R2 objects that hold
  raw messages, large bodies and attachments. Use mailbox snapshots for mail.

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
