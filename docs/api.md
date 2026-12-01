# API

Every `/api/mailboxes/:id` route requires access to that mailbox. A **viewer** (read-only delegate) may only use `GET`/`HEAD` and the read-only AI routes under `/ai`; anything that changes the mailbox answers `403`.

| Method | Path | Who |
|---|---|---|
| GET | `/api/health` | anyone |
| GET | `/api/me` | signed in |
| GET/POST/DELETE | `/api/admin/domains[/:domain]` | admin |
| GET/POST/DELETE | `/api/admin/mailboxes[/:id]` | admin |
| GET/PUT/DELETE | `/api/admin/mailboxes/:id/members[/:email]` | admin |
| GET | `/api/mailboxes/:id/labels` | mailbox member (with total/unread counts) |
| GET | `/api/mailboxes/:id/threads?label=INBOX&cursor=&limit=` | mailbox member |
| GET | `/api/mailboxes/:id/threads?q=from:alice budget&tz=-60` | mailbox member (search; `tz` is the browser's timezone offset) |
| GET | `/api/mailboxes/:id/threads/:threadId` | mailbox member |
| GET | `/api/mailboxes/:id/messages/:messageId/attachments/:attachmentId[?inline=1\|preview=1]` | mailbox member (`preview` serves safe types inline) |
| GET | `/api/mailboxes/:id/messages/:messageId/attachments.zip` | mailbox member (every attachment as a ZIP) |
| GET | `/api/mailboxes/:id/messages/:messageId/raw` | mailbox member ("Show original") |
| GET (WebSocket) | `/api/mailboxes/:id/events` | mailbox member: pushes `threads.changed` |
| POST | `/api/mailboxes/:id/threads/modify` `{threadIds, addLabelIds, removeLabelIds}` | mailbox member |
| POST | `/api/mailboxes/:id/messages/modify` `{changes: [{messageId, addLabelIds, removeLabelIds}]}` | mailbox member (per-message changes and undo) |
| POST | `/api/mailboxes/:id/threads/delete` `{threadIds}` | mailbox member (Trash/Spam only, permanent) |
| POST/PATCH/DELETE | `/api/mailboxes/:id/labels[/:labelId]` | mailbox member (user labels) |
| GET/PATCH | `/api/mailboxes/:id/settings` `{signature, undoSendSeconds, spamFilter, vacation}` | mailbox member |
| GET | `/api/mailboxes/:id/usage` | mailbox member (message count and sizes) |
| GET/POST | `/api/mailboxes/:id/blocked-senders` `{value}` | mailbox member (address or domain; value returned in the list) |
| DELETE | `/api/mailboxes/:id/blocked-senders/:blockedId` | mailbox member |
| GET | `/api/mailboxes/:id/export.mbox` | mailbox member (download everything) |
| POST | `/api/mailboxes/:id/threads/snooze` `{threadIds, until}` | mailbox member (`until` in ms, in the future) |
| POST | `/api/mailboxes/:id/threads/unsnooze` `{threadIds}` | mailbox member |
| GET | `/api/mailboxes/:id/contacts?q=pri&limit=8` | mailbox member (recipient suggestions: saved contacts, then your mail history) |
| GET/POST | `/api/mailboxes/:id/address-book[?q=]` `{name, emails, phone?, company?, notes?}` | mailbox member (saved contacts) |
| PUT/DELETE | `/api/mailboxes/:id/address-book/:contactId` | mailbox member |
| POST | `/api/mailboxes/:id/address-book/delete` `{contactIds}` | mailbox member |
| GET | `/api/mailboxes/:id/address-book/other?q=&limit=` | mailbox member (people from your mail who aren't saved) |
| POST | `/api/mailboxes/:id/address-book/import` `{vcf}` | mailbox member (vCard text; merges by email address) |
| GET | `/api/mailboxes/:id/address-book.vcf` | mailbox member (export as vCard 3.0) |
| GET/POST | `/api/mailboxes/:id/filters` `{query, actions, applyToExisting?}` | mailbox member |
| DELETE | `/api/mailboxes/:id/filters/:filterId` | mailbox member |
| POST | `/api/mailboxes/:id/drafts` `{to, cc, bcc, subject, html, trackOpens?, parent?: {messageId, kind: "reply"\|"forward"}}` | mailbox member |
| GET/PUT/DELETE | `/api/mailboxes/:id/drafts/:draftId` | mailbox member (open, save, discard; `trackOpens` is the Open Tracking preference) |
| POST/DELETE | `/api/mailboxes/:id/drafts/:draftId/attachments[/:attachmentId]` | mailbox member (upload: raw body, `?filename=`) |
| POST | `/api/mailboxes/:id/drafts/:draftId/send` `{at?}` | mailbox member (`at` schedules the send; without it the undo-send delay applies) |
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
| GET/PUT | `/api/extensions/calendar` `{enabled, sidebar, events}` | signed in (own calendar; up to 500 events) |
| GET (public) | `/t/:mailboxId/:messageId.:signature.gif` | anyone with the URL (the Open Tracking pixel; no API auth) |
| POST | `/api/mailboxes/:id/ai/summarize` `{threadId}` | mailbox member, AI on (streams plain text) |
| POST | `/api/mailboxes/:id/ai/write` `{instructions, parentMessageId?, subject?, to?, current?}` | mailbox member, AI on (streams plain text) |
| POST | `/api/mailboxes/:id/ai/chat` `{messages, tz}` | mailbox member, AI on (AI SDK UI message stream) |
| GET | `/api/push` | signed in (the VAPID public key browsers subscribe with) |
| GET | `/api/push/subscription?endpoint=` | signed in (which mailboxes notify this browser) |
| PUT | `/api/push/subscription` `{subscription, mailboxIds, replaces?}` | signed in (empty `mailboxIds` turns it off; only mailboxes you can open are kept) |
| POST | `/api/push/subscription/remove` `{endpoint}` | signed in |
| POST | `/api/push/test` `{endpoint}` | signed in (sends a sample notification) |

`threads?label=` takes a label ID or `ALL` (All Mail). Threads in Trash or Spam are hidden from every other view and from the counts.

`/api/extensions` routes are per user. The few that name a mailbox check access to it like any other mailbox route, and one-click unsubscribe needs write access.

Open tracking is opt-in per draft. The send route reads `trackOpens` from the saved draft and enables the pixel only when the sender's Open Tracking extension is on and the server has `TRACKING_SECRET`. A message detail includes `openTracking: {opens, firstOpenedAt, lastOpenedAt} | null`; the timestamps are null until the first fetch. Sending a draft whose preference is on while tracking is unavailable still sends it, with `SendResult.tracking: "off"`.
