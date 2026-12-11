# cfw-mailbox

Self-hosted, Gmail-style webmail that runs entirely on your own Cloudflare account. Inspired by Cloudflare's [agentic-inbox](https://github.com/cloudflare/agentic-inbox).

- **Receive** with [Email Routing](https://developers.cloudflare.com/email-routing/), **send** with [Email Service](https://developers.cloudflare.com/email-service/).
- **Each mailbox** lives in its own SQLite-backed [Durable Object](https://developers.cloudflare.com/durable-objects/). Raw messages and attachments are stored in [R2](https://developers.cloudflare.com/r2/).
- **Many users, many domains.** Admins add domains and mailboxes and grant people access. Each user switches between the mailboxes they're allowed to open, as an owner, a member, or a read-only viewer. A mailbox can also answer at **aliases** with their own display name, and each person can keep their own signature, alias Reply-To and default From, with the mailbox settings as the fallback. A domain can send unknown addresses to a **catch-all** mailbox.
- **Sign-in** uses [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/). The Worker verifies every request's Access token itself and enforces per-mailbox permissions.
- **One hostname, many mail domains.** A deployment serves one hostname and admins add as many mail domains as they need. Admins are global to the deployment; a mailbox role limits that one mailbox.

**[Try the demo](https://prastavna.github.io/cfw-mailbox/)**: the real interface with made-up mail. It runs entirely in your browser, so nothing is sent and it resets when you reload.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Prastavna/cfw-mailbox)

## What the Deploy button sets up

The button forks the repository, creates a Workers Builds project and deploys the
Worker. It provisions the R2 bucket, the Durable Objects and the delivery-events
queues, applies the database migrations, and asks for the main secrets.

It cannot finish a mail service on its own. The domain, Access policy and mail
routing are operator decisions.

| Step | Automatic? |
|---|---|
| Worker build and deploy | Yes |
| R2 bucket | Yes |
| Durable Objects and migrations | Yes |
| `cfw-mailbox-email-events` and its dead-letter queue | Yes |
| Hourly backup cron | Yes |
| Cloudflare Access application and policy | No. Enable one-click Access or create an application, then set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`. |
| Administrator list | Set `ADMIN_EMAILS` when prompted, or as a secret. |
| Encryption and tracking secrets | `ENCRYPTION_KEY` is requested; `TRACKING_SECRET` is optional. |
| Email Routing and MX/catch-all | No. Enable it for the domain and point the catch-all at the Worker. |
| Email Service onboarding | No. Enable it for each sending domain. |
| First domain and mailbox | No. Add them under `/admin`. |
| Provider delivery events | Optional. Set `EVENTS_SETUP_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, then use **Delivery events** under `/admin`. |
| Open Tracking Access bypass | Optional. Add a bypass for `/t/*` and `/c/*`. |

After the deploy, open `/admin`. The **Setup** checklist shows each remaining step
and whether real mail has arrived or gone out. [Deploying](docs/deploying.md) has
the full runbook.

<p align="center">
  <img src="docs/images/mailbox-showcase.png" alt="cfw-mailbox on desktop and mobile" width="900">
</p>

## Features

- Threaded mail with archive, delete, spam, read/unread, stars and nested labels, all undoable
- Read with the conversation list beside or below the open conversation (vertical or horizontal split view, with a draggable divider), and keep the sidebar short with secondary folders under **More**
- Gmail-style compose: rich text, attachments, auto-saved drafts, signature, undo send, schedule send, send and archive, and a nudge when a mentioned attachment is missing. Your signature, default From and alias identities are yours alone, with the mailbox settings as the fallback
- **Mail merge**: send a personalized template to a group or a pasted list, paced, with a running total under Scheduled and one click to stop the rest
- **Calendar invitations**: read the event, time and place in the message, add it to the built-in Calendar, and reply Accept / Maybe / Decline with a proper iCalendar response
- **Provider delivery events**: Cloudflare Email Service events reach the Sent list through an optional queue, so **Delivered**, **Bounced**, **Rejected** and **Marked as spam** carry the provider's own report
- Search with Gmail's operators, snooze, vacation responder, keyboard shortcuts, and filters that label, forward, or route incoming mail to a teammate — and can be edited, paused and reordered
- Spam handling that works on its own: mail that fails authentication (and mail from senders you block) goes to Spam, with a warning banner; no blacklists or body scanning needed. Only the receiving server's `Authentication-Results` header counts
- Optional **Screener** for first contact: mail from people you have never written to waits for one click of Allow or Block, keeping the Inbox for senders you know
- Address book with **mailing lists (groups)**, vCard import and export (including `CATEGORIES`), and recipient suggestions from your contacts, groups and mail history
- Trash and Spam empty themselves after 30 days; **retention rules** archive or trash older conversations on a schedule, with a preview before anything moves; download any mailbox as mbox
- **Import** old mail from an mbox (Google Takeout), a single `.eml` or a zip of `.eml` files, with upload progress, pause/resume and duplicate-safe re-runs. A ZIP is capped at 64 MB
- **Team triage** for shared mailboxes: assign a conversation to a member, keep internal notes beside it with `@mentions` that reach the person, and find your work under **Assigned to me**
- **Scheduled point-in-time snapshots** of every mailbox, configurable from Advanced → Backups, with an in-app merge restore and a downloadable ZIP; each snapshot keeps per-person writing identities, and a restore never rewinds the read, star or label state of existing messages. An **activity log** covers settings, filters, imports, exports, downloads and failed admin actions, with filters and CSV/JSON export
- Installable app with new-mail, snooze and approval notifications, offline reading and swipe actions on phones
- Light, dark or follow-the-OS theme, picked from the top bar and remembered per browser
- Admin page at `/admin` for domains, mailboxes and members, with a **People** directory that grants and revokes registry administrators. `ADMIN_EMAILS` remains the bootstrap, and a mailbox owner can manage that mailbox's members
- **Storage use** in Settings shows message bytes against a 50 GB soft R2 budget and warns when the share is high; nothing is refused at that size
- **Update check** on the Advanced page: which release you run, and a dot when a newer one exists (one cached GitHub request; `UPDATE_CHECK=off` disables it)
- Six optional extensions, each turned on per user from the 9-dot menu (see below)
- Optional **MCP endpoint** at `/mcp`: let Claude Code, Cursor and other MCP clients read, search, draft and send mail
- **Scoped API tokens** for scripts and agents, limited to the mailboxes and actions you choose; their sends wait for approval by default, in an **Approvals** folder beside Drafts
- **Signed webhooks** and a live **event stream** (SSE) for integrations, with retries, delivery logs and one-time secrets
- **Analytics** for the last 7, 30 or 90 days: sent, delivered, bounced, opened, clicked and received counts, per-message engagement, inbound auth and folder breakdowns, and local storage use

## Extensions

Optional features live behind the **9-dot menu** at the top right. Each person turns them on for themselves: until then an extension adds nothing to the interface and its API refuses requests. Settings are per user, not per mailbox, and turning one off keeps its data.

| Extension | What it does |
|---|---|
| **AI Assistant** | Summarise a conversation, draft replies, rewrite text, or ask questions about the mailbox with your own provider. [Details](docs/ai-assistant.md) |
| **Open Tracking** | Record when a mail app fetches an image or someone follows a link in a message you chose to track. Approximate by design. [How it works](docs/architecture.md#open-tracking) |
| **Templates** | Save messages you send often and insert them with `{{name}}`, `{{first}}`, `{{email}}` and `{{company}}` filled in. |
| **Follow-ups** | Pick 2, 3 or 7 days when sending; conversations nobody answers come back under Follow-ups. |
| **Unsubscribe** | Use the sender's `List-Unsubscribe` link, with true one-click where it's offered. |
| **Calendar** | A personal month with events, plus an optional mini month in the sidebar. |

Extensions never add another host or domain. See [Extensions](docs/extensions.md) for the details.

## Quick start

```bash
pnpm install
pnpm dev
```

This signs you in as `dev@example.com` (an admin) on `localhost`. Open <http://localhost:5173/admin> to add a domain and a mailbox. Sending is simulated locally. Extensions are in the 9-dot menu at the top right.

## Requirements

- Node.js 24 or later and pnpm 12 or later. `.nvmrc` pins Node 24.
- A Cloudflare account and a domain whose DNS is on Cloudflare.
- Email Routing for receiving and Email Service for sending, both enabled for each mail domain.
- Cloudflare Access for sign-in, unless you use local development only.

A small or evaluation deployment can start on the Workers Free plan. Sending to
arbitrary recipients needs Workers Paid; the Free plan can send only to verified
destinations. See [Plans and cost](docs/deploying.md#plans-and-cost) for the full
table.

`pnpm run deploy` creates the delivery-events queue and its dead-letter queue
before it deploys. The Deploy to Cloudflare button provisions them too, so a new
install does not need a separate queue command.

## Compatibility

Version 1.0 starts the supported 1.x line. Within 1.x:

- the HTTP API, MCP tools and stored data keep their current shape; removal or a
  breaking change waits for a major release;
- database changes are forward-only and apply themselves on first use;
- `wrangler.jsonc` is part of each update, so deploy the code and the
  configuration together;
- downgrading is not supported. Restore from a backup instead.

The update check compares your build with the newest **final** release, not a
prerelease.

## Browser support

The app supports the current and previous major versions of Chrome, Edge,
Firefox and Safari. Chrome and Edge can install it as an app; on iPhone and iPad
use **Share → Add to Home Screen**. Notifications on iPhone and iPad need iOS
16.4 or later and the installed app. See [Browser support](docs/deploying.md#browser-support).

## Support

- Questions and ideas: open a GitHub issue.
- Security problems: follow [SECURITY.md](SECURITY.md), not a public issue.
- What to include in a bug report: [SUPPORT.md](SUPPORT.md).

## Out of scope

These are deliberate gaps for 1.0 and are not planned as part of the 1.x line:

- IMAP, SMTP and JMAP access
- PGP and S/MIME encryption or signing
- CardDAV and CalDAV sync
- Localization and translated interfaces

## Docs

- [Deploying](docs/deploying.md): setup, limits, backups
- [Development](docs/development.md): code layout, local dev, tests, the demo
- [Using the mailbox](docs/using.md): actions, search operators, snooze, filters, contacts, extensions, the installed app, shortcuts
- [Extensions](docs/extensions.md): the six optional features and how to turn them on
- [How it works](docs/architecture.md): receiving, sending, safe rendering, security
- [AI Assistant](docs/ai-assistant.md): providers, keys and prompts for the AI extension
- [MCP server](docs/mcp.md): use mail from Claude Code, Cursor and other MCP clients
- [API](docs/api.md): HTTP endpoints
- [Release 1.0](docs/release-1.0.md): checklist, upgrade, rollback and backup drill
- [Changelog](CHANGELOG.md): what changed in each release
- [Agent skills](skills/README.md): install the project and extension skills with `npx skills add`

## Stack

React 19 + React Router (framework mode) · Tailwind v4 + shadcn/ui · TanStack Query · Hono + Zod · Durable Objects (SQLite) + Drizzle · R2 · Vitest in the Workers runtime.

## License

Apache License 2.0. See [LICENSE](LICENSE). Changes are listed in
[CHANGELOG.md](CHANGELOG.md), and security reports follow [SECURITY.md](SECURITY.md).
