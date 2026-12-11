# API

Every `/api/mailboxes/:id` route requires access to that mailbox. A **viewer** (read-only delegate) may only use `GET`/`HEAD` and the read-only AI routes under `/ai`; anything that changes the mailbox answers `403`.

Every response, including errors, carries `X-Request-Id`. Give an operator that value when a request fails; the Worker's structured error log uses the same ID.

| Method | Path | Who |
|---|---|---|
| GET | `/api/health` | anyone; `{ok, version, checks}` |
| GET | `/api/me` | signed in (for a token: its email, mailboxes, each mailbox's `aliases`, and `isAdmin` from `ADMIN_EMAILS`, the registry or a token's `admin` scope) |
| GET | `/api/unified/threads?label=INBOX&cursor=&limit=` or `?q=…` | signed in: the inbox or a search merged across every mailbox the caller can open; rows carry `mailboxId`, `mailboxAddress` and `mailboxDisplayName` |
| GET/POST | `/api/tokens` `{name, email, scopes, mailboxIds?, expiresInDays?}` | admin (or a token with the `admin` scope); the secret is in the `POST` response only |
| DELETE | `/api/tokens/:id` | admin (or `admin` scope); revokes the token |
| GET/POST | `/api/webhooks` `{name, url, events, mailboxIds?, enabled?}` | admin or `webhooks:manage`; the `POST` response contains the signing secret, shown once |
| GET/PATCH/DELETE | `/api/webhooks/:id` | admin or `webhooks:manage` |
| POST | `/api/webhooks/:id/rotate-secret` | admin or `webhooks:manage`; the new secret is shown once and the old one stops verifying |
| POST | `/api/webhooks/:id/test` | admin or `webhooks:manage`; one real attempt, answers `{ok, status, error, deliveryId}` |
| GET | `/api/webhooks/:id/deliveries?limit=50` | admin or `webhooks:manage`; the newest 100 attempts per endpoint |
| POST | `/api/webhooks/deliveries/:deliveryId/retry` | admin or `webhooks:manage`; queues and tries it once now |
| GET (SSE) | `/api/events?mailbox=&since=` | signed in with `mail:read` (repeatable `mailbox`, or every accessible one, at most 20) |
| GET/POST/DELETE | `/api/admin/domains[/:domain]` | admin; deleting a domain also removes its delivery-event subscription |
| GET | `/api/admin/health` | admin: readiness for the directory Durable Object, R2 and the Email Service binding; answers `{ok, version, checks}` |
| GET | `/api/admin/setup` | admin: the first-run checklist (Access, administrator, encryption, R2, queue, domain, mailbox, receiving, sending and optional features) |
| GET | `/api/admin/jobs` | admin: bounded counts and newest failures for backups, imports, webhooks and the outbox |
| GET | `/api/admin/events` | admin: whether the optional Email Service event setup is configured, the queue, and its subscriptions |
| POST | `/api/admin/events/subscribe` | admin: create or update one Email Service event subscription per sending domain (needs `EVENTS_SETUP_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`) |
| GET | `/api/admin/users` | admin: everyone the directory knows (mailboxes and roles, `isAdmin`, `bootstrapAdmin`, token count and last use) |
| POST | `/api/admin/users/:email/admin` | admin: grants administrator access through the registry; an `ADMIN_EMAILS` entry is already an admin |
| DELETE | `/api/admin/users/:email/admin` | admin: revokes a registry administrator; an `ADMIN_EMAILS` entry cannot be revoked here |
| GET | `/api/admin/domains/health` | admin: per-domain setup checks (mailbox count, aliases, catch-all, whether mail has actually arrived or been sent) |
| PUT | `/api/admin/domains/:domain/catch-all` `{mailboxId \| null}` | admin (the mailbox must be on that domain) |
| GET/POST | `/api/admin/aliases[?mailboxId=]` `{address, mailboxId, displayName?}` | admin (aliases on a served domain; the address must not be a mailbox or another alias) |
| PATCH | `/api/admin/aliases/:address` `{displayName}` | admin (the name messages from that alias carry; empty uses the mailbox's name) |
| DELETE | `/api/admin/aliases/:address` | admin |
| GET/POST/DELETE | `/api/admin/mailboxes[/:id]` | admin |
| PATCH | `/api/admin/mailboxes/:id` `{displayName}` | admin: renames a mailbox; 1–100 characters, used on mail sent from it and in the mailbox list |
| GET/PUT/DELETE | `/api/admin/mailboxes/:id/members[/:email]` | admin |
| GET | `/api/admin/update[?fresh=1]` | admin: the running version, the latest GitHub release, and the newest release this person has opened Advanced for; the GitHub answer is cached for six hours unless `fresh=1` |
| POST | `/api/admin/update/seen` `{version}` | admin: clears the Advanced dot for that release |
| GET | `/api/admin/audit?limit=100&action=&actor=&target=&q=&since=&until=&before=` | admin: the newest administrative changes (actor, action, target, non-secret detail), filtered and at most 5000 |
| GET | `/api/admin/audit/export?format=csv\|json&…` | admin: the same filtered log as a downloadable file |
| GET | `/api/admin/backups/settings` | admin: the deployment-wide snapshot schedule (`enabled`, `hourUtc`, `keep`) |
| PUT | `/api/admin/backups/settings` `{enabled?, hourUtc?, keep?}` | admin: saves the schedule; `hourUtc` is 0–23 and `keep` is 1–90 |
| GET | `/api/admin/mailboxes/:id/backups` | admin: point-in-time snapshots for one mailbox, newest first |
| POST | `/api/admin/mailboxes/:id/backups` | admin: queues a manual snapshot; answers `202 {backup}` (an active snapshot is returned instead of starting a second) |
| GET | `/api/admin/mailboxes/:id/backups/:backupId/download` | admin: the snapshot as a ZIP of `manifest.json` and `messages.mbox` |
| POST | `/api/admin/mailboxes/:id/backups/:backupId/restore` `{metadata?}` | admin: starts a merge restore as an import job; `metadata` defaults to true and also restores settings, labels, filters, blocked senders, contacts and per-user identities |
| DELETE | `/api/admin/mailboxes/:id/backups/:backupId` | admin: deletes one snapshot and its R2 objects |
| GET | `/api/admin/backup` | admin: the directory as a JSON file (domains, mailboxes, aliases, members, webhook endpoints), attachment named `cfw-mailbox-backup-YYYY-MM-DD.json` |
| POST | `/api/admin/backup/restore` `{dryRun?, backup}` | admin: merges a backup without overwriting anything; `dryRun` answers what would be added; a restore is audited |
| GET | `/api/mailboxes/:id/labels` | mailbox member (with total/unread counts) |
| GET | `/api/mailboxes/:id/threads?label=INBOX&cursor=&limit=` | mailbox member |
| GET | `/api/mailboxes/:id/threads?q=from:alice budget&tz=-60` | mailbox member (search; `tz` is the browser's timezone offset) |
| GET | `/api/mailboxes/:id/threads/:threadId[?before=]` | mailbox member (newest 50 messages; pass `earlierCursor` as `before` for the next page; internal notes are omitted for a viewer) |
| GET | `/api/mailboxes/:id/members` | mailbox member (everyone who can open the mailbox, for assignment) |
| PUT/DELETE | `/api/mailboxes/:id/members/:email` | a mailbox owner or an admin: `PUT {role}` adds or changes a member, `DELETE` removes one; the last owner cannot be removed or demoted (`409`) |
| POST | `/api/mailboxes/:id/threads/:threadId/assign` `{to}` | mailbox member (`to` is a member's address, or `null` to unassign; viewers refused) |
| POST | `/api/mailboxes/:id/threads/:threadId/notes` `{body, mentions?}` | mailbox member (plain text, at most 4000 characters; `mentions` names up to 20 owners, members or administrators who can read the note) |
| DELETE | `/api/mailboxes/:id/threads/:threadId/notes/:noteId` | the note's author or a mailbox owner |
| GET | `/api/mailboxes/:id/messages/:messageId/attachments/:attachmentId[?inline=1\|preview=1]` | mailbox member (`preview` serves safe types inline) |
| GET | `/api/mailboxes/:id/messages/:messageId/attachments.zip` | mailbox member (every attachment as a ZIP) |
| GET | `/api/mailboxes/:id/messages/:messageId/raw` | mailbox member ("Show original"; received mail is the stored copy, and sent mail has the rebuilt copy stored after send; sent mail from an older version may have none, so use `/eml`) |
| GET | `/api/mailboxes/:id/messages/:messageId/eml` | mailbox member (that message as a `.eml` download; sent mail is rebuilt) |
| GET | `/api/mailboxes/:id/messages/:messageId/delivery` | mailbox member (the message's delivery status and event timeline) |
| GET (WebSocket) | `/api/mailboxes/:id/events` | mailbox member: pushes `threads.changed`, `thread.assigned`, `thread.mentioned` and `send.failed` |
| POST | `/api/mailboxes/:id/threads/modify` `{threadIds, addLabelIds, removeLabelIds}` or `{labelId, addLabelIds, removeLabelIds}` | mailbox member (`labelId` applies to every conversation in that folder; not undoable) |
| POST | `/api/mailboxes/:id/messages/modify` `{changes: [{messageId, addLabelIds, removeLabelIds}]}` | mailbox member (per-message changes and undo) |
| POST | `/api/mailboxes/:id/threads/delete` `{threadIds}` or `{labelId: "TRASH"\|"SPAM"}` | mailbox member (Trash/Spam only, permanent; `labelId` empties the folder) |
| POST/PATCH/DELETE | `/api/mailboxes/:id/labels[/:labelId]` | mailbox member (user labels; `/` nests them, ancestors are created automatically, renaming or deleting one carries its subtree) |
| GET/POST | `/api/mailboxes/:id/filters` | mailbox member (rules; each has `enabled` and a `position`) |
| PATCH/DELETE | `/api/mailboxes/:id/filters/:filterId` | mailbox member (`{query?, actions?, enabled?}`; edits and pauses without deleting) |
| POST | `/api/mailboxes/:id/filters/reorder` `{ids}` | mailbox member (every current rule once, in the new run order) |
| GET/PATCH | `/api/mailboxes/:id/settings` `{signature, undoSendSeconds, spamFilter, screener, vacation, agentSend, allowedRecipients, retention, aliasIdentities, defaultFrom}` | mailbox member (`retention` is `{enabled, archiveAfterDays, trashAfterDays, keepStarred}`; ages are 30–3650 days or `null`; `aliasIdentities` maps an existing alias to `{signature?, replyTo}`; `defaultFrom` is an address this mailbox owns or `null`; `signature`, `defaultFrom` and `aliasIdentities` are per user, and the rest are shared; `GET` returns the caller's merged view) |
| GET | `/api/mailboxes/:id/usage` | mailbox member (message count and sizes, plus `snapshotCount` and `snapshotBytes` from the kept snapshots) |
| POST | `/api/mailboxes/:id/retention/preview` `{archiveAfterDays, trashAfterDays, keepStarred}` | mailbox member: counts and sample subjects, changes nothing |
| POST | `/api/mailboxes/:id/retention/run` | mailbox member: runs one cleanup pass now and returns `{archived, trashed, more}`; audited as `mailbox.retention` |
| GET | `/api/mailboxes/:id/analytics?days=30&tz=0` | mailbox member, viewers included (local aggregates for a 7/30/90-day window; `tz` is the browser's timezone offset) |
| GET | `/api/mailboxes/:id/screener` | mailbox member (first-time senders grouped: sender, name, count, latestSubject, latestAt, firstAt, hasAttachments) |
| GET | `/api/mailboxes/:id/screener/:sender` | mailbox member (that sender's Screener conversations as a `ThreadPage`) |
| POST | `/api/mailboxes/:id/screener/:sender` `{action: "allow"\|"block"}` | mailbox member (`mail:organize` for tokens; viewers refused) |
| GET | `/api/mailboxes/:id/approvals?status=pending&limit=` | mailbox member (`count=1` answers `{count}` for the sidebar) |
| GET/PATCH | `/api/mailboxes/:id/approvals/:approvalId` `{to?, cc?, bcc?, subject?, html?}` | mailbox member (`PATCH` edits the held draft while pending) |
| POST | `/api/mailboxes/:id/approvals/:approvalId/approve` | mailbox member who is a person, never a token |
| POST | `/api/mailboxes/:id/approvals/:approvalId/reject` `{note?}` | mailbox member who is a person (discards the draft) |
| GET/POST | `/api/mailboxes/:id/blocked-senders` `{value}` | mailbox member (address or domain; value returned in the list) |
| DELETE | `/api/mailboxes/:id/blocked-senders/:blockedId` | mailbox member |
| GET | `/api/mailboxes/:id/export.mbox[?threads=id,id]` | mailbox member (download everything, or only the chosen conversations; at most 500 IDs) |
| GET | `/api/mailboxes/:id/export.zip?threads=id,id` | mailbox member (the chosen conversations as a ZIP of `.eml` files) |
| GET | `/api/mailboxes/:id/imports` | mailbox member (import jobs, newest first, with progress) |
| GET | `/api/mailboxes/:id/imports/:importId` | mailbox member (one job's status and counts) |
| POST | `/api/mailboxes/:id/imports` `{kind: "mbox"\|"eml"\|"zip", filename, size}` | mailbox member (starts a job and an R2 multipart upload; answers `{importId, uploadId, partSize}`) |
| PUT | `/api/mailboxes/:id/imports/:importId/parts/:partNumber` | mailbox member (raw part bytes, at most 10 MB, part numbers 1–10000; answers `{etag}`) |
| POST | `/api/mailboxes/:id/imports/:importId/complete` `{parts: [{partNumber, etag}]}` | mailbox member (finishes the upload and queues the job) |
| POST | `/api/mailboxes/:id/imports/:importId/pause\|resume\|cancel` | mailbox member (cancel aborts the upload and removes the file) |
| POST | `/api/mailboxes/:id/threads/snooze` `{threadIds, until}` | mailbox member (`until` in ms, in the future) |
| POST | `/api/mailboxes/:id/threads/unsnooze` `{threadIds}` | mailbox member |
| GET | `/api/mailboxes/:id/contacts?q=pri&limit=8` | mailbox member (recipient suggestions: saved contacts, then your mail history) |
| GET/POST | `/api/mailboxes/:id/address-book[?q=]` `{name, emails, phone?, company?, notes?}` | mailbox member (saved contacts) |
| PUT/DELETE | `/api/mailboxes/:id/address-book/:contactId` | mailbox member |
| POST | `/api/mailboxes/:id/address-book/delete` `{contactIds}` | mailbox member |
| GET | `/api/mailboxes/:id/address-book/other?q=&limit=` | mailbox member (people from your mail who aren't saved) |
| POST | `/api/mailboxes/:id/address-book/import` `{vcf}` | mailbox member (vCard text; merges by email address, CATEGORIES become groups) |
| GET | `/api/mailboxes/:id/address-book.vcf` | mailbox member (export as vCard 3.0, with group names as CATEGORIES) |
| GET | `/api/mailboxes/:id/address-book/groups[?q=&limit=]` | mailbox member (mailing lists, as summaries with `memberCount`) |
| POST | `/api/mailboxes/:id/address-book/groups` `{name, members}` | mailbox member |
| GET/PUT/DELETE | `/api/mailboxes/:id/address-book/groups/:groupId` | mailbox member (GET returns the members; DELETE leaves contacts alone) |
| GET/POST | `/api/mailboxes/:id/mail-merges` `{subject, html, recipients, from?}` | mailbox member (starts a personalized send; returns its progress) |
| GET | `/api/mailboxes/:id/mail-merges/:mergeId` | mailbox member (recipient-by-recipient status) |
| POST | `/api/mailboxes/:id/mail-merges/:mergeId/cancel` | mailbox member (stops recipients not yet sent) |
| GET/POST | `/api/mailboxes/:id/filters` `{query, actions, applyToExisting?}` | mailbox member (`actions` adds `forwardTo`, `neverSpam` and `assignTo`; `forwardTo` needs the `mailboxes:manage` scope for tokens, forwarding is skipped for addresses this deployment delivers locally, and `assignTo` must be a member, an owner or the caller) |
| POST | `/api/mailboxes/:id/filters/preview` `{query}` | mailbox member (counts matching conversations and returns up to three subjects; changes nothing) |
| DELETE | `/api/mailboxes/:id/filters/:filterId` | mailbox member |
| POST | `/api/mailboxes/:id/drafts` `{to, cc, bcc, subject, html, trackOpens?, from?, parent?: {messageId, kind: "reply"\|"forward"}}` | mailbox member (`from` is the mailbox address or one of its aliases) |
| GET/PUT/DELETE | `/api/mailboxes/:id/drafts/:draftId` | mailbox member (open, save, discard; `trackOpens` is the Open Tracking preference; send `version` to get a `409` instead of overwriting another window's save) |
| POST/DELETE | `/api/mailboxes/:id/drafts/:draftId/attachments[/:attachmentId]` | mailbox member (upload: raw body, `?filename=`) |
| POST | `/api/mailboxes/:id/drafts/:draftId/send` `{at?}` | mailbox member (`at` schedules the send; without it the undo-send delay applies; an `Idempotency-Key` header makes a retry return the first answer) |
| POST | `/api/mailboxes/:id/drafts/:draftId/cancel-send` | mailbox member (undo send, or cancel a schedule) |
| GET | `/api/extensions` | signed in (extensions and whether each is on) |
| GET/PUT | `/api/extensions/ai` `{enabled, provider, model, baseUrl, apiKey}` | signed in (own settings; the key is write-only) |
| GET | `/api/extensions/ai/models` | signed in (models from the provider) |
| POST | `/api/extensions/ai/test` | signed in (a tiny request to check the key and model) |
| POST | `/api/extensions/ai/rewrite` `{text, mode?, instructions?}` | signed in, AI on (streams plain text) |
| GET/PUT | `/api/extensions/tracking` `{enabled, trackByDefault}` | signed in (own settings; `ready` says whether the server has a secret) |
| GET/PUT | `/api/extensions/templates` `{enabled, templates}` | signed in (own templates; up to 100) |
| GET/PUT | `/api/extensions/followups` `{enabled, followUps}` | signed in (own reminders) |
| GET | `/api/extensions/followups/status?mailboxId=` | mailbox member (reminders with their subject and whether they were answered) |
| POST | `/api/extensions/followups` `{mailboxId, threadId, draftId, dueAt}` | mailbox member (due at most 400 days ahead) |
| PATCH | `/api/extensions/followups/:id` `{dueAt}` | signed in (own reminder) |
| DELETE | `/api/extensions/followups/:id` | signed in (own reminder) |
| DELETE | `/api/extensions/followups/draft/:draftId` | signed in (removes a reminder when its send is undone) |
| GET/PUT | `/api/extensions/unsubscribe` `{enabled}` | signed in (own setting and history) |
| GET | `/api/extensions/unsubscribe/info?mailboxId=&threadId=` | mailbox member (the newest received message's unsubscribe options) |
| POST | `/api/extensions/unsubscribe/one-click` `{mailboxId, messageId}` | mailbox member (RFC 8058 POST to the sender's own link; viewers refused) |
| GET/PUT | `/api/extensions/calendar` `{enabled, sidebar, events}` | signed in (own calendar; up to 500 events; an event may carry `uid` from its invitation) |
| GET | `/api/extensions/calendar/export.ics` | signed in (the whole calendar as `text/calendar`) |
| POST | `/api/extensions/calendar/import.ics` `{ics}` | signed in (merge events by UID, up to the 500-event limit) |
| GET (public) | `/t/:mailboxId/:messageId.:signature.gif` | anyone with the URL (the Open Tracking pixel; no API auth) |
| GET (public) | `/c/:mailboxId/:messageId.:signature?u=<target>` | anyone with the URL (the Click Tracking redirect; 302 to the target, no API auth) |
| POST | `/api/mailboxes/:id/ai/summarize` `{threadId}` | mailbox member, AI on (streams plain text) |
| POST | `/api/mailboxes/:id/ai/write` `{instructions, parentMessageId?, subject?, to?, current?}` | mailbox member, AI on (streams plain text) |
| POST | `/api/mailboxes/:id/ai/chat` `{messages, tz}` | mailbox member, AI on (AI SDK UI message stream) |
| GET | `/api/push` | signed in (the VAPID public key browsers subscribe with) |
| GET | `/api/push/subscription?endpoint=` | signed in (which mailboxes notify this browser, and its event preferences) |
| PUT | `/api/push/subscription` `{subscription, mailboxIds, replaces?, preferences?}` | signed in (empty `mailboxIds` turns it off; only mailboxes you can open are kept; `preferences` is a partial object with `newMail`, `snooze`, `assignment`, `mention` and `approval`) |
| POST | `/api/push/subscription/remove` `{endpoint}` | signed in |
| POST | `/api/push/test` `{endpoint}` | signed in (sends a sample notification) |

`threads?label=` takes a label ID, `ALL` (All Mail), or `ASSIGNED` (the caller's own assignments). Threads in Trash, Spam or the Screener are hidden from the other views and from the counts (Trash still shows everything trashed).

## Aliases and catch-all

Incoming mail is routed by address: an exact mailbox first, then an alias (`aliases`), then the domain's catch-all (`domains.catch_all_mailbox_id`), and otherwise rejected as an unknown recipient. A plus tag (`user+tag@domain`) is stripped before routing and still reaches the same recipient. Only domains this deployment serves can carry aliases or a catch-all, and a catch-all must be a mailbox on that same domain.

Everyone who can open a mailbox sees its aliases in `GET /api/me` (`mailbox.aliases`, sorted). A mailbox may not be created at an alias's address, aliases may not duplicate a mailbox or another alias, and deleting a mailbox deletes its aliases and clears any catch-all pointing at it. Deleting a domain still refuses while it has mailboxes.

A received message's `MessageDetail.deliveredTo` is the envelope address that reached the mailbox, without the plus tag — an alias or, for unknown addresses, the catch-all address. A draft's `from` may only be the mailbox's own address or one of its aliases; anything else answers `400`, at create, update and send time. Replying to mail delivered to an alias starts the draft from that alias; new mail and everything else starts from the mailbox address.

## Screener

With `screener: true`, mail from an unknown sender is filed under `SCREENER` instead of `INBOX` (still `UNREAD`), and does not notify or push. "Unknown" means all of: not the mailbox's own address or an alias, not a saved address-book contact, never a recipient of a message this mailbox sent, not previously allowed, no existing message from them outside the Screener, not a local mailbox on this deployment, and not a no-reply sender or bounce. Bulk, list and auto-reply headers are written by the sender, so they don't exempt first contact. Filters still run, so a filter that archives or trashes the message wins.

`GET /api/mailboxes/:id/screener` groups waiting mail by sender, newest first. `GET /api/mailboxes/:id/screener/:sender` returns that sender's Screener conversations as a `ThreadPage`. `POST` with `{action: "allow"}` records the sender as allowed and moves their Screener mail to the Inbox; `block` records them as blocked, adds the address to the blocked-senders list and moves the mail to Spam. Turning the setting on does not move existing mail, and turning it off leaves Screener mail where it is. Screened mail is hidden from Inbox, All Mail, labels, search and the other folders, and is counted only under Screener; a conversation that already has visible Inbox or Sent mail stays visible, with the screened message in the Screener backlog, and `in:screener` finds it in search.

## Webhooks

`POST /api/webhooks` accepts `events` as a non-empty subset of the seven types: `message.received`, `message.sent`, `message.delivery_failed`, `message.bounced`, `message.opened`, `message.clicked` and `approval.requested`. `mailboxIds: []` (or omitted) follows every mailbox; otherwise the endpoint only hears about the listed mailboxes. A token with `webhooks:manage` can only name mailboxes it can open, and cannot create an all-mailboxes endpoint. The URL must be `https://` on port 443 and a public host name: IP literals, localhost, private names, `*.internal`, throwaway development hosts, and this deployment's own host are refused when the endpoint is saved and again before every attempt.

Every request is `POST` with a JSON body and these headers:

| Header | Value |
|---|---|
| `X-Mailbox-Event` | the event type, e.g. `message.received` |
| `X-Mailbox-Delivery` | the delivery ID (stable across retries) |
| `X-Mailbox-Timestamp` | seconds since the epoch, when this attempt was signed |
| `X-Mailbox-Attempt` | `1` … `6` |
| `X-Mailbox-Signature` | `v1=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>` |

The body is `{id, type, created_at, mailbox, data}`; `data` carries the message's IDs, sender, recipients, subject, snippet, attachment flag, labels, folder and spam flag, plus `detail` (`recipient`, `reason`, `url`, `providerMessageId`, `approvalId`, `requestedBy`) where the event has one. It never contains the message body. A screened message still produces `message.received`, with `SCREENER` in `labels` and `folder: "screener"`; mail from a blocked sender produces no event. An `approval.requested` event describes the held draft (`data.id` is the draft's message ID) with `detail.approvalId` and `detail.requestedBy`.

A `2xx` settles the delivery. Anything else is retried after 1 minute, 5 minutes, 30 minutes, 2 hours and 6 hours, then marked `failed`. An endpoint disables itself after 20 consecutive failed attempts spread over at least 12 hours; a success resets the streak.

`GET /api/events` is a `text/event-stream` with the same event types. Query `mailbox=` once per mailbox (at most 20; omitted means every mailbox the caller can open) and `since=` or `Last-Event-ID` to resume. Each message has `id:`, `event:` and `data:`, is replayed for up to 24 hours, and a comment is sent every 25 seconds. The stream ends after about four minutes so clients reconnect; access is re-checked while it is open.

## API tokens

A token is sent as `Authorization: Bearer ttk_<id>_<secret>`. It acts as the email it was created for, with these scopes:

| Scope | Allows |
|---|---|
| `mail:read` | every `GET`/`HEAD` mailbox route, including search, attachments, exports and the AI assistant |
| `mail:draft` | creating, editing, attaching to and discarding drafts |
| `mail:send` | `POST /drafts/:id/send` and `cancel-send` |
| `mail:organize` | labels, filters, blocked senders, the Screener, snooze, message changes, imports and the address book |
| `mailboxes:manage` | everything `mail:organize` allows, plus mailbox settings, the agent-send approval policy and forwarding mail out of the mailbox (`forwardTo`) |
| `webhooks:manage` | the webhook routes |
| `admin` | `/api/tokens` and `/api/admin/*` |

A token can only use the mailboxes in `mailboxIds`; an empty list means every mailbox its email can open. Requests for any other mailbox answer `404`, so IDs can't be probed. A request that needs a scope the token lacks answers `403`; unknown writes are refused rather than allowed by default. Browser users keep the role checks described above.

## Agent send approvals

`agentSend` on the mailbox decides what a token's send does:

| `agentSend` | Behaviour |
|---|---|
| `approve` (default) | if every recipient (To, Cc, Bcc) is in `allowedRecipients` (an address, or `@domain`), send as usual; otherwise hold it and answer `202 {status: "pending_approval", approvalId, mailboxId}` |
| `draft_only` | `403`; the token may save drafts but not send them |
| `auto` | send as usual |

A held send does not enter the Outbox. It waits under Approvals until a person approves it or rejects it (discarding the draft). The approval records a digest of the draft — addresses, subject, body, tracking choice and attachment IDs — when it is requested; approving sends that reviewed content, and a token that rewrites the draft afterwards gets `409` instead of having the substituted message sent. Only a browser session can decide; tokens answer `403` even with `admin`. Editing a pending approval edits the draft behind it and re-checks the binding. If the draft is deleted, its approval becomes `rejected` with an error.

`/api/extensions` routes are per user. The few that name a mailbox check access to it like any other mailbox route, and one-click unsubscribe needs write access.

Open tracking is opt-in per draft. The send route reads `trackOpens` from the saved draft and enables the pixel only when the sender's Open Tracking extension is on and the server has `TRACKING_SECRET`. A message detail includes `openTracking: {opens, firstOpenedAt, lastOpenedAt} | null`; the timestamps are null until the first fetch. Sending a draft whose preference is on while tracking is unavailable still sends it, with `SendResult.tracking: "off"`.

## Draft versions

`DraftDetail.version` starts at `0` and increments on every `PUT`. A save that includes an older `version` answers `409` and changes nothing, so two tabs can't silently overwrite each other. The composer sends the version it last read and shows **Draft changed elsewhere** when it loses the race. Omitting `version` keeps last-write-wins for older clients and agent tools.

## Idempotent sends

`POST /api/mailboxes/:id/drafts/:draftId/send` accepts an `Idempotency-Key` header (1–200 visible ASCII characters). The first request stores its answer; a retry with the same key gets that answer and HTTP status back without sending again. The key is scoped to the mailbox and the draft: reusing it for another draft, or for another `send_email` call, answers `409`. A refused or failed send releases the key, so retrying it can still succeed. Keys are kept for 24 hours.

The MCP tools `send_draft` and `send_email` take the same value as an `idempotencyKey` argument. `send_email` reserves the key before creating the draft, so a retry returns the original `draftId` rather than creating a second one.

## Delivery status

Every outbound message has a ledger of `DeliveryEvent`s — `queued`, `sent`, `delivered`, `soft_bounced`, `bounced`, `rejected`, `failed`, `complained`, `opened`, `clicked` and `attachment_downloaded` — with a source (`send`, `pixel`, `redirect`, `download`, `dsn` or `provider`). `GET /api/mailboxes/:id/messages/:messageId/delivery` answers `{status, opened, clicked, events}`, oldest event first; a message that isn't in the mailbox answers `404`.

Provider events are recorded from the Queue consumer. They need the optional queue and domain subscription in [Deploying](deploying.md#delivery-events); without them the ledger still has the app's own `send`, `pixel`, `redirect`, `download` and `dsn` rows.

`ThreadSummary` carries `deliveryStatus`, `opened` and `clicked` for the conversation's newest sent message. They are only meaningful in Sent; other folders receive the same fields harmlessly. A sent message's `MessageDetail.delivery` is `{status, opened, clicked}`; received mail has `delivery: null`.

The public `/c/…` link is only put into the HTML part of a tracked send. Its HMAC covers the mailbox, the message and the target URL, so a token for one link cannot redirect to another; only `http`/`https` targets are accepted. Invalid or missing tokens redirect to `/`. A signed-in member following their own link is not counted.

## Analytics

`GET /api/mailboxes/:id/analytics?days=30&tz=0` answers one window of local data for any mailbox member, including a read-only viewer; a token needs `mail:read`. `days` is `7`, `30` or `90` (default `30`) and `tz` is `Date#getTimezoneOffset()` in minutes, the same convention as search; anything else answers `400`. The window is `[local midnight days-1 days ago, now)`, so the last bucket is today's partial day. Every response day is present, zero-filled.

Cohorts: **sent** is `SENT` labelled mail with `sent_at` in the window; **received** is mail with none of `SENT`, `DRAFT` or `OUTBOX` and `received_at` in the window. Spam, Screener and Trash are included in the received totals and broken out separately. Delivery figures come from `messages.delivery_status` for the sent cohort: `pending` means `null`, `queued`, `sent` or `soft_bounced`. Opens come from `message_opens`, clicks from `delivery_events` of type `clicked`. Rates are fractions in `[0,1]`, or `null` when the denominator is zero: delivery/bounce/complaint against sent, open/click against delivered when there are deliveries and sent otherwise.

The response is `{window, overview, engagement, inbound, usage}`:

- `window`: `{days, start, end, tzOffsetMinutes, dates}`. `start`/`end` are UTC milliseconds, `dates` is every local `YYYY-MM-DD` in the window, oldest first.
- `overview`: sent/delivered/bounced/failed/rejected/complained/pending/opened/clicked/received counts, `rates` and a per-day `timeseries`. A sent-cohort series is counted on the message's `sent_at` day; received on its `received_at` day.
- `engagement`: totals with open/click rates, the newest 100 sent messages (`id, threadId, subject, sentAt, recipientCount, status, opens, lastOpenedAt, clicks, lastClickedAt`) and clicked links grouped by URL, newest activity first, at most 50.
- `inbound`: received and unread counts, folders (`inbox`, `spam`, `screener`, `trash`, `archive`, first match in that order), an SPF/DKIM/DMARC histogram (`pass`, `fail` for `fail`/`softfail`/`permerror`/`temperror`, `none` for `none`/missing, `other`), the top 20 senders (newest display name, count, last received time) and the top 10 recipients by `delivered_to`, falling back to the mailbox address.
- `usage`: local storage (`messages`, `messageBytes`, `databaseBytes`, `databaseLimitBytes`, attachments count and bytes) plus the window's sent/received counts.

Analytics is computed from this mailbox's own SQLite data only. Cloudflare's delivery confirmation and DMARC reports are not included.

## Importing mail

`POST /api/mailboxes/:id/imports` takes `{kind, filename, size}` where `kind` is `mbox`, `eml` or `zip`, and starts an R2 multipart upload. It answers `201 {importId, uploadId, partSize}` (`partSize` is 8 MiB). Upload each part with `PUT /api/mailboxes/:id/imports/:importId/parts/:partNumber` (raw bytes, at most 10 MiB, part numbers 1–10000); each answers `{etag}`. Finish with `POST …/complete` and `{parts: [{partNumber, etag}]}`. Completing queues the job and arms the mailbox alarm.

Limits: 2 GB per file, 64 MB per ZIP, 10,000 parts. A ZIP is read whole, so the smaller cap keeps it inside a Worker's memory. A message over 25 MB is skipped and counted; a `ZIP` entry that isn't a `.eml` file, has an unsafe path or is encrypted is skipped too.

`GET /api/mailboxes/:id/imports` lists jobs newest first and `GET …/imports/:importId` returns one, both as `{id, kind, filename, size, status, cursor, imported, skipped, failed, error, restoreId, createdAt, updatedAt}`. `restoreId` is set when the job restores a snapshot rather than importing a user's file. Status is `uploading`, `queued`, `running`, `paused`, `done`, `failed` or `cancelled`. `POST …/pause` stops after the current message, `resume` queues it again and `cancel` stops it, aborts a still-uploading multipart upload and deletes the uploaded file. Jobs belong to their mailbox: an ID from another mailbox answers `404`.

Imported mail keeps its original `Date` and Message-ID, threads by `In-Reply-To`/`References` only (no `Re:` subject guessing), and maps `X-Gmail-Labels` or `X-Mailbox-Labels` (`Inbox`, `Sent`, `Drafts`, `Spam`, `Trash`, `Starred`, `Important`, Gmail's `Category …` categories and ordinary label names, creating user labels as needed). `Opened`/`\Seen` and `\Flagged`/`Starred` set read and starred state. Each message gets a deterministic ID derived from its Message-ID (or a content hash when it has none), and an existing Message-ID is never stored twice, so running the same import again adds nothing. Filters, the Screener, the vacation responder, notifications, push and webhooks are never run for imported mail, and it never emits a `message.received` event.

## Mailbox snapshots and restore

A snapshot is self-contained: `manifest.json` (settings, user labels, filters, blocked senders, saved contacts, per-user writing identities and counts) plus `messages.mbox` (every message at or below the rowid cutoff when the snapshot starts, except drafts and the outbox, with `X-Mailbox-Labels` and `X-Mailbox-Received-At` headers). It is stored in R2 under `backups/<mailbox>/<backup>/`. `GET/PUT /api/admin/backups/settings` sets the deployment-wide schedule: automatic snapshots on or off, the UTC hour they run, and how many successful snapshots to keep (14 by default). The Worker wakes hourly and only the selected hour takes snapshots; **Back up now** on the admin page queues one manually. A mailbox never has two queued or running snapshots.

`POST /api/admin/mailboxes/:id/backups/:backupId/restore` merges rather than replaces: messages are imported through the ordinary job path and de-duplicated by Message-ID, so mail that arrived after the snapshot stays, and a second restore adds nothing. With `metadata: true` (the default) it also puts back the manifest's mailbox settings, user labels and colours, filters (old label IDs are mapped to the restored ones), blocked senders and saved contacts. The restore is an import job, so its progress is at `GET /api/mailboxes/:id/imports/:importId` and it can be paused or cancelled; cancelling never deletes the snapshot. The mbox is not deleted when the job finishes.

## Audit log

`GET /api/admin/audit` returns newest first and accepts `action`, `actor` (person or token), `target`, `q` (matches actor, target, detail or action), `since`/`until` (ms since epoch, `until` exclusive), `before` (for paging) and `limit` (default 100, at most 5000). `GET /api/admin/audit/export` takes the same filters and `format=csv` or `format=json`, and answers a downloadable file.

Actions cover the directory (domains, mailboxes, aliases, members, tokens, webhooks), mailbox settings and retention runs, labels, filters, imports and exports, downloaded mail, webhook tests and delivery retries, mailbox snapshots and restores, conversation assignments, and refused or failed admin requests (`admin.denied` / `admin.failed`). Rows carry the actor and, for a token, its ID; details are small and never include mail bodies or secrets. The newest 5000 rows are kept; older rows are pruned on write.
