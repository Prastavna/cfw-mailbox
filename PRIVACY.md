# Privacy

cfw-mailbox is self-hosted software. The person or organisation that deploys it
is the **data controller** for the mail, accounts and settings in that
deployment. The project maintainers do not run your deployment and do not
receive your data.

This page describes the data flows in the software. It is not legal advice.
Each operator must review their own obligations, including any applicable data
protection law.

## Data the deployment stores

- **Mail.** Received messages, sent copies, drafts, attachments, labels,
  contacts, calendar events and delivery records are stored in the Cloudflare
  account of the operator.
- **Accounts and directory data.** Domains, mailboxes, aliases, members, API
  tokens, webhooks and audit entries are stored in the deployment.
- **Settings.** Per-user extension settings, signatures, notification
  subscriptions and similar preferences are stored in the deployment.
- **Secrets.** API token hashes, webhook secrets and AI provider keys are stored
  encrypted or hashed. `ENCRYPTION_KEY` protects the encrypted values.

Durable Objects hold the databases. R2 holds raw messages, large bodies and
attachments. The operator controls retention, snapshots, backups and deletion.

## Third parties

The deployment calls these services. Each one receives only what the feature
needs.

| Service | Purpose | Data sent |
|---|---|---|
| Cloudflare Workers and Durable Objects | Runs the app and stores mailbox databases | Request data, mail metadata, settings |
| Cloudflare R2 | Stores raw messages, large bodies, attachments and backups | Message content and files |
| Cloudflare Email Routing | Receives inbound mail | Inbound messages and envelope data |
| Cloudflare Email Service | Sends outbound mail and reports delivery events | Outbound messages, recipients, provider message IDs |
| Cloudflare API | Optional admin setup of Email Service event subscriptions | Domain names, zone IDs, queue ID and subscription settings; no mail bodies |
| Cloudflare Access | Verifies sign-in | Access token, identity claims |
| Cloudflare Workers AI | Optional AI Assistant provider | The prompt and the mail content the user chooses to send |
| The user's own AI provider | Optional AI Assistant provider | The prompt and the mail content the user chooses to send |
| GitHub | Update check | The running version in the `User-Agent`; no account data |
| Browser push services | New-mail and approval notifications | An encrypted notification payload |
| Webhook targets | Operator-configured integrations | Event data without the message body |
| Unsubscribe targets | One-click unsubscribe at the user's request | A one-click request to the sender's own URL |

Cloudflare processes data under its own terms and in the regions of the
operator's account. The other services process data under their own terms. The
operator chooses which optional features to enable.

The update check is off with `UPDATE_CHECK=off`. It then makes no request to
GitHub.

## Cookies and local storage

The app uses the Access session cookie for sign-in. It keeps interface
preferences, offline mail and device notification settings in the browser's
local storage. Offline mail is opt-in per device. A shared computer should not
use offline mail.

## Logs and analytics

The app keeps an audit log of administrative changes and a delivery ledger.
Neither stores mail bodies or secrets. Cloudflare keeps request logs under the
operator's account settings. The app has no third-party analytics, advertising
or tracking script. Open Tracking and Click Tracking are opt-in per message and
store aggregate timestamps and counts, not IP addresses or user agents.

## Retention and deletion

The operator sets retention rules and snapshot schedules. Trash and Spam empty
after 30 days by default. Deleting a mailbox removes its database and its R2
objects. Backups and snapshots follow their own retention settings. Remove a
member or revoke an API token to stop future access.

## Your rights

Contact the operator of the deployment you use to ask about access,
correction, export or deletion of your data. The project maintainers cannot
access a deployment they do not run.

## Changes

This page can change with the software. A material change appears in
[CHANGELOG.md](CHANGELOG.md).
