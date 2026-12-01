# How it works

## How receiving works

1. Email Routing calls the Worker's `email()` handler. Unknown recipients and messages over 25 MiB are rejected.
2. The Worker parses the message with `postal-mime` and puts the raw `.eml`, the attachments and any HTML body over 256 KB into R2 under `mailboxes/<id>/messages/<messageId>/`.
3. The mailbox Durable Object stores the message in one transaction. It skips duplicates (same Message-ID, since Email Routing may redeliver), finds the thread (by `In-Reply-To`/`References`, then by a reply arriving before its parent, then by a `Re:` subject within 30 days), labels it `INBOX` + `UNREAD`, runs your filters, and notifies connected browsers. The vacation responder answers afterwards, if it's on. Before filtering, it also checks the sender: blocked addresses and domains, and messages whose `Authentication-Results` fail (DMARC failed, or SPF failed with no DKIM), are filed as `SPAM` and recorded in `spam_signals` for the warning banner.
4. If storing fails, the R2 uploads are removed and the error is rethrown, so the delivery fails instead of the message being silently dropped.

To try it locally while `pnpm dev` runs, post a raw message to the local email endpoint:

```bash
curl -X POST "localhost:5173/cdn-cgi/handler/email?from=alice@sender.test&to=hello@example.com" \
  --data-binary $'From: alice@sender.test\r\nTo: hello@example.com\r\nSubject: Hi\r\n\r\nHello!\r\n'
```

## Plus addressing and reply webhooks

Mail to `user+tag@domain` is filed under `user@domain`. If `REPLY_WEBHOOK_URL` is set, the Worker also POSTs each tagged message as JSON (tag, message ID, sender, recipients, subject, text and base64 attachments) to that URL, with `Authorization: Bearer $REPLY_WEBHOOK_SECRET` when the secret is set. This lets another service match a reply to whatever sent it. The webhook is best-effort: it is tried twice, failures are logged and never bounce or drop the mail, and redeliveries are forwarded too so the receiver can deduplicate. Leave `REPLY_WEBHOOK_URL` unset to disable it.

## How sending works

1. A draft is a message with the `DRAFT` label, saved as you type. A reply or forward joins the original's thread and records `In-Reply-To`/`References`; a forward also copies the original's attachments. The quoted text is kept out of the editor and appended as one block marked `gmail_quote`, so it folds away in Gmail and here.
2. **Send** moves the draft to `OUTBOX` and sets a Durable Object alarm for the end of the undo window (5–30 seconds, or off, in Settings). **Undo** moves it back to Drafts if it hasn't gone yet.
3. When the alarm fires, the mailbox hands the message to Cloudflare Email Service (`env.EMAIL.send`), from the mailbox's address and display name. On success it becomes `SENT` in the same thread, with the Message-ID Email Service returned, so replies to it thread correctly.
4. If Email Service refuses the message (unverified sender, suppressed recipient, too large…), it goes back to Drafts with the reason, and open tabs show it. Temporary failures (rate limits, delivery errors) are retried after 1, 5 and 15 minutes.

Limits follow Email Service: 50 recipients, 32 attachments and 25 MB per message.

A send by an API token goes through the same path, with one guard in front of it (`workers/mailbox/agent-send.ts`): if the mailbox's `agentSend` is `draft_only` it is refused; if it is `approve` and any recipient is outside `allowedRecipients`, the draft stays a draft and an `approvals` row is written instead of an `OUTBOX` label. A person approves it later, which calls the same send path. Approvals live in the mailbox's SQLite database and mirror the draft (editing one edits the draft), so there is no second copy to drift.

## Open tracking

Open Tracking is an optional per-user extension, off until someone turns it on. When a draft has tracking on, `buildEmail` adds a 1×1 image to the HTML part at send time only, pointing at `/t/<mailbox>/<message>.<signature>.gif`. The public route checks an HMAC before touching the mailbox, returns the same image for invalid tokens, and records the first/last fetch and a count in the mailbox's Durable Object. Stored drafts, thread HTML and mbox exports never contain the pixel, and the plain-text part is untouched. The signature is derived from `TRACKING_SECRET`; rotating it stops opens being recorded for mail that was already sent. A deployment can set `TRACK_BY_DEFAULT_DOMAINS` so new messages from those domains (apex and subdomains) start tracked; an explicit composer choice, including turning it off, still wins.

The numbers are approximate. Apple Mail Privacy Protection and Gmail's image proxy may fetch the image when a message is delivered, and many clients block remote images until the reader asks for them. The UI therefore says “no open recorded”, not “not opened”.

## Delivery ledger and click tracking

Each mailbox keeps one append-only table, `delivery_events`, describing what happened to every outbound message. A row has an `email_id` (`messages.id`, not the RFC 5322 Message-ID), a `type` (`queued`, `sent`, `delivered`, `soft_bounced`, `bounced`, `rejected`, `failed`, `complained`, `opened`, `clicked`, `attachment_downloaded`), a `source` (`send`, `pixel`, `redirect`, `dsn`, `provider`), the recipient or URL when relevant, an error cause and detail, JSON metadata, `occurred_at` and an optional `dedupe_key`. The unique partial index on `dedupe_key` makes a redelivered provider event a no-op. `messages.delivery_status` caches the collapsed lifecycle so the Sent list needs no aggregate query; deleting a message deletes its events.

The vocabulary and `latestStatus()` live in `shared/delivery.ts`, shared by the Worker and the UI. The newest **terminal** outcome wins, so a late complaint overrides an earlier delivery while a `sent` or a soft bounce cannot downgrade a delivery. A new send attempt starts at its newest `queued` event, so retrying a failed message does not leave it looking failed. Engagement (`opened`, `clicked`) is recorded but never changes the status.

`MailboxDO.deliver` writes `queued` when a message enters OUTBOX, then `sent` with the provider Message-ID, or `failed` after the last attempt. A retryable failure writes `soft_bounced` and the alarm retries: that is a note about an attempt, not an outcome. Inbound delivery reports (`multipart/report; report-type=delivery-status`) are parsed in `workers/email/dsn.ts`; `5.x.x` becomes `bounced`, `4.x.x` becomes `soft_bounced`, and the report itself is still stored as ordinary mail. Matching is by the original Message-ID, best-effort.

When a tracked draft is sent, `buildEmail` adds the pixel and then wraps every absolute `http(s)` link in the HTML part as `/c/<mailbox>/<message>.<signature>?u=<encoded target>`. The token is an HMAC-SHA256 over `mailboxId|messageId|url`, so it cannot be reused for another link; `mailto:`, `#`, non-http(s) links and our own `/c/` and `/t/` routes are left alone. The public route verifies the token, rate-limits by IP, records a `clicked` event with the URL, and answers a `302` with `Referrer-Policy: no-referrer` and `Cache-Control: no-store`; an invalid token redirects to `/`, so the route is never an open redirect. A signed-in member following their own link is detected with the Access token and not counted. The wrapper is applied only to the outgoing HTML: stored drafts, the Sent copy and mbox exports keep the original links.

## Notifications and offline mail

**Push.** Each install makes its own VAPID key pair the first time someone turns notifications on and keeps it in the registry Durable Object, so there's nothing to configure. A browser's subscription is stored with the mailboxes it wants to hear about. When a message is stored still unread in the Inbox (after filters), the Worker encrypts a small payload (sender, subject, a line of text) for each subscribed browser with the `aes128gcm` Web Push encoding and sends it to that browser's push service. Only that browser can read it. Whether the user may still open the mailbox is checked again before every notification. Subscriptions the push service reports as gone are deleted. The Worker only delivers to the major push services (Google, Mozilla, Apple, Microsoft), so a made-up endpoint can't make it call arbitrary URLs.

**Service worker** (`public/sw.js`). It keeps the app's code and pages so Mail opens without a connection, and shows notifications (a click opens the conversation). With **Offline mail** on, it also keeps the answers to the API reads that matter for reading (you, labels, settings, folder lists, conversations, inline images): fresh from the network when online, the saved copy when not, marked so the app can say it's showing saved mail. The app keeps the newest Inbox conversations saved in the background. Saved mail is tied to the signed-in user: a different account in the same browser wipes it first.

## Reading mail safely

HTML mail is sanitised with DOMPurify, which strips scripts, event handlers, forms and embeds. It is then rendered in an iframe with no script permission. A Content Security Policy inside that iframe blocks remote images, CSS backgrounds and fonts until the user clicks **Display images**, so senders can't track opens. `cid:` images are served from the message's own attachments, and links open in a new tab without a referrer.

## Security

- **Sign-in:** every API request must carry a valid Cloudflare Access token for this application, checked by the Worker itself; mailbox access is then checked per mailbox, and unknown or forbidden mailboxes answer 404. A `ttk_` API token authenticates as the person it belongs to, within its scopes and mailbox list; only a SHA-256 hash of its secret is stored, compared in constant time. The legacy `MCP_TOKEN` still works as an all-scope token.
- **Cross-site requests:** state-changing requests must be JSON (which forces a CORS preflight) and come from the app's own origin; WebSocket upgrades must too.
- **Pages** are sent with a per-request nonce Content Security Policy (no inline scripts without the nonce, no framing, no plugins) and `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy` and, over HTTPS, HSTS. Static files get the same via `public/_headers`.
- **Notifications** are end-to-end encrypted for the subscribed browser (RFC 8291) and signed with this install's VAPID key (RFC 8292). They're only sent to people who can still open the mailbox, and only to known push services.
- **Mail content** is sanitised and shown in a sandboxed iframe with its own stricter policy (see [Reading mail safely](#reading-mail-safely)). Attachments and "Show original" are served with `nosniff` and a sandboxing CSP, and only images display inline.
- **Open tracking** is off by default and per-message. It stores only aggregate open timestamps and a count — no IP address or user agent. The pixel and click routes are the only public endpoints; each verifies a signed token before addressing a mailbox, and the pixel returns the same image for invalid tokens.
- **Click tracking** uses the same opt-in. The redirect verifies an HMAC over the mailbox, message and target before addressing a mailbox, only redirects to `http(s)`, and records no IP address. Invalid tokens go to `/`, never to a user-supplied URL, so the public route cannot be used as an open redirect.
