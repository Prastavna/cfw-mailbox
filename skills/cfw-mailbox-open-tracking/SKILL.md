---
name: cfw-mailbox-open-tracking
description: Work on the cfw-mailbox Open Tracking extension. Use for pixel tokens, HMAC signing/verification, the public /t/ route, open counts, the composer tracking switch, sent-message status, TRACKING_SECRET, Access/Bot Fight rules for the pixel, privacy, or tracking tests.
license: Apache-2.0
---

# cfw-mailbox Open Tracking

An optional, per-user extension that records when a recipient's mail app fetches
an image from a message the user chose to track. It is deliberately approximate:
proxies may fetch images on delivery, and many clients block images until the
reader asks for them.

## Key files

```
extensions/tracking/pixel.ts      token sign/verify, URL, 1×1 GIF, response headers
extensions/tracking/route.ts      public GET/HEAD /t/ handler
extensions/tracking/routes.ts     /api/extensions/tracking settings
workers/index.ts                  dispatches /t/* before the React Router fallback
workers/api/index.ts              send route: checks settings, picks the origin
workers/mailbox/MailboxDO.ts      sendDraft, deliver, recordOpen, migration 10
workers/email/outbound.ts         withTrackingPixel + buildEmail injection
shared/api.ts                     OpenTracking, DraftFields.trackOpens, SendResult.tracking
shared/extensions.ts              TrackingSettings
app/components/extensions/
  TrackingSettingsDialog.tsx      on/off and “track by default”
app/components/mail/compose/
  ComposeWindow.tsx               “Track opens” switch, saved with the draft
app/components/mail/ThreadView.tsx open status line on sent messages
app/lib/extensions.ts             useExtensionReady("tracking"), settings hooks
test/tracking.test.ts             token, send, pixel, cleanup and migration tests
e2e/tracking.spec.ts              settings, composer and status E2E
```

## Data model (mailbox migration 10)

- `messages.track_opens` — the composer's saved **preference** for the draft. It
  is not evidence that a message was sent with tracking.
- `messages.tracking_origin` — set only when a tracked send is **queued**. This
  is the marker `getThread` uses; it is cleared by `cancelSend` and by a
  permanent send failure, but the preference is kept.
- `message_opens` — one row per message: `first_opened_at`, `last_opened_at`,
  `open_count`. No IP, no user agent.
- An `AFTER DELETE ON messages` trigger removes the open row; do not rely on
  foreign-key enforcement.

`MessageDetail.openTracking` is non-null only when `tracking_origin` is set and
the message carries `SENT`. A tracked but unopened message is
`{ opens: 0, firstOpenedAt: null, lastOpenedAt: null }`.

## Send path

1. The composer saves `trackOpens` with the draft (`DraftFields`/`DraftDetail`),
   so cancel-send, scheduled-send edits and reopening keep the choice.
2. `POST /api/mailboxes/:id/drafts/:draftId/send` loads the draft and, when
   `trackOpens` is true, checks the caller's tracking settings. Tracking is
   enabled only if the extension is on and `TRACKING_SECRET` is set. The public
   origin comes from `APP_ORIGIN` or the send request's origin.
3. If the draft asks for tracking but it is unavailable, the message is sent
   untracked and `SendResult.tracking` is `"off"`; the composer shows a notice.
   Do not fail the send or silently drop it.
4. `MailboxDO.sendDraft` rejects tracking when `html_body` is blank, writes
   **only** `tracking_origin` (never overwrite `track_opens`), and returns
   `tracking: "on" | "off"`.
5. `deliver` signs the token and puts `trackingUrl` on `OutgoingMessage`.
   `buildEmail` prepends the image to the HTML. The stored draft, thread HTML,
   plain-text part and mbox export never contain the pixel.
6. On success, `tracking_origin` stays. On a retry it stays. On a permanent
   failure or `cancelSend`, it is cleared.

## Token and pixel

- Input: `v1:<mailboxId>:<messageId>`.
- Token: HMAC-SHA256 with `TRACKING_SECRET`, truncated to 16 bytes and
  base64url-encoded (22 chars). Deterministic, so retries reuse it.
- URL: `<origin>/t/<mailboxId>/<messageId>.<token>.gif`.
- `verifyTrackingToken` recomputes the token and compares in constant time-ish
  fashion. It does not use WebCrypto's truncated-HMAC `verify` (it rejects
  truncated signatures).
- The route:
  - accepts `GET` (records) and `HEAD` (no record), returns 405 otherwise;
  - requires `TRACKING_SECRET` and a valid token; every invalid case returns
    the same GIF so there is no enumeration oracle;
  - verifies the HMAC **before** calling `getMailbox`, so an invented URL
    cannot instantiate arbitrary Durable Objects;
  - rate-limits by `CF-Connecting-IP` with `TRACK_LIMITER`; if the limiter
    throws or refuses, record nothing and still return the image;
  - returns the image first and records via `ctx.waitUntil`;
  - sets `Cache-Control: private, no-store`, `CDN-Cache-Control: no-store`,
    `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and
    `Cross-Origin-Resource-Policy: cross-origin` (the app-wide default is
    `same-origin`, so this must be set explicitly).
- `recordOpen` ignores drafts/untracked messages, debounces repeat fetches for
  60 seconds, upserts `message_opens`, and broadcasts `threads.changed` so an
  open tab refreshes.

## Settings and UI

`GET/PUT /api/extensions/tracking` returns `{ enabled, trackByDefault, ready }`.
`ready` means the server has a valid `TRACKING_SECRET`; it is not a user
setting. Settings live in `registry.user_extensions` with id `tracking`.

`TRACK_BY_DEFAULT_DOMAINS` (comma-separated, apex and subdomains) is a
deployment-wide default: `createDraft` stores `trackOpens: true` when the
request omits the field, and `/me` returns `trackingByDefault` per mailbox so
the composer starts the switch on. An explicit `trackOpens: false` still wins;
this is a default, not enforcement.

The launcher tile opens `TrackingSettingsDialog`. The composer shows the switch
only when `useExtensionReady("tracking")` is true; a new draft follows
`trackByDefault`,
an existing draft keeps its saved choice. A new draft's switch stays disabled
until the settings load, instead of showing an unknown value as off. The
conversation shows “Tracking on · no open recorded yet” or “Open recorded ·
fetched N× · 2h ago”. Use `formatRelativeShort`; `formatMessageDate` is too
long for that line.

## Deployment requirements

The pixel must be reachable by recipients' mail clients:

- **Access** — add a Bypass policy for `/t/*` only. One-click Access may not
  support path scoping; if not, use a custom domain and keep the app protected.
- **Bot Fight Mode** — free Bot Fight Mode applies to all traffic and cannot be
  path-exempted with a WAF Skip rule. Disable it for the zone, or use Super Bot
  Fight Mode with a Skip rule for `/t`.
- **Secrets/vars** — `TRACKING_SECRET` is required; `APP_ORIGIN` is optional and
  defaults to the send request's origin. Rotating `TRACKING_SECRET` invalidates
  pixel URLs in already-sent mail.
- **Limits** — `TRACK_LIMITER` is 120 requests/minute/IP by default.

## Reliability caveats

- Apple Mail Privacy Protection and Gmail's image proxy may fetch the image on
  delivery, producing false opens.
- Outlook and many clients block remote images, producing false negatives.
- Corporate scanners may prefetch the URL.
- Therefore the UI says “no open recorded”, never “not opened”, and the docs
  call the count approximate. Do not present it as a delivery or read receipt.

## Testing

- `test/tracking.test.ts` covers token round trips/tampering, pixel injection,
  settings, tracking on/off, empty HTML, cancel-send, permanent failure,
  debounce, HEAD, invalid tokens, draft messages, delete-trigger cleanup and the
  v9→v10 migration.
- Use `handleTracking(request, env, ctx)` with a fake `waitUntil` to await
  `recordOpen` deterministically.
- Inspect DO SQL with `runInDurableObject`; backdate `last_opened_at` to test the
  debounce window.
- `e2e/tracking.spec.ts` is serial because settings belong to the single dev
  user; reset with `PUT /api/extensions/tracking { enabled: false }` in
  `beforeEach`.
- The local send simulator does not expose the sent HTML; assert the pixel URL
  in Vitest from the captured `OutgoingMessage`.

## Pitfalls

- Do not inject the pixel into `html_body`; only `buildEmail` may add it.
- Do not overwrite `track_opens` in `sendDraft`; it is the draft preference.
- Do not call `getMailbox` before verifying the token.
- Do not reuse `rateLimit()` from `workers/api/common.ts` on the public route:
  it throws `HttpError`, which becomes a 500 outside Hono.
- Do not add `ON DELETE CASCADE` and assume it runs; keep the delete trigger.
- Do not add the pixel to plain text or rewrite links in v1.
- If you add columns, append a migration; never edit migration 10 after it has
  shipped.
