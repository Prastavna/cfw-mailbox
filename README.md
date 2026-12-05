# cfw-mailbox

Self-hosted, Gmail-style webmail that runs entirely on your own Cloudflare account. Inspired by Cloudflare's [agentic-inbox](https://github.com/cloudflare/agentic-inbox).

- **Receive** with [Email Routing](https://developers.cloudflare.com/email-routing/), **send** with [Email Service](https://developers.cloudflare.com/email-service/).
- **Each mailbox** lives in its own SQLite-backed [Durable Object](https://developers.cloudflare.com/durable-objects/). Raw messages and attachments are stored in [R2](https://developers.cloudflare.com/r2/).
- **Many users, many domains.** Admins add domains and mailboxes and grant people access. Each user switches between the mailboxes they're allowed to open, as an owner, a member, or a read-only viewer. A mailbox can also answer at **aliases** with their own display name, signature, Reply-To and default From, and a domain can send unknown addresses to a **catch-all** mailbox.
- **Sign-in** uses [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/). The Worker verifies every request's Access token itself and enforces per-mailbox permissions.

**[Try the demo](https://prastavna.github.io/cfw-mailbox/)**: the real interface with made-up mail. It runs entirely in your browser, so nothing is sent and it resets when you reload.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Prastavna/cfw-mailbox)

<p align="center">
  <img src="docs/images/mailbox-showcase.png" alt="cfw-mailbox on desktop and mobile" width="900">
</p>

## Features

- Threaded mail with archive, delete, spam, read/unread, stars and nested labels, all undoable
- Read with the conversation list beside or below the open conversation (vertical or horizontal split view, with a draggable divider), and keep the sidebar short with secondary folders under **More**
- Gmail-style compose: rich text, attachments, auto-saved drafts, signature, undo send, schedule send, send and archive, and a nudge when a mentioned attachment is missing
- **Mail merge**: send a personalized template to a group or a pasted list, paced, with a running total under Scheduled and one click to stop the rest
- **Calendar invitations**: read the event, time and place in the message, add it to the built-in Calendar, and reply Accept / Maybe / Decline with a proper iCalendar response
- Search with Gmail's operators, snooze, vacation responder, keyboard shortcuts, and filters that label, forward, or route incoming mail to a teammate — and can be edited, paused and reordered
- Spam handling that works on its own: mail that fails authentication (and mail from senders you block) goes to Spam, with a warning banner; no blacklists or body scanning needed
- Optional **Screener** for first contact: mail from people you have never written to waits for one click of Allow or Block, keeping the Inbox for senders you know
- Address book with **mailing lists (groups)**, vCard import and export (including `CATEGORIES`), and recipient suggestions from your contacts, groups and mail history
- Trash and Spam empty themselves after 30 days; **retention rules** archive or trash older conversations on a schedule, with a preview before anything moves; download any mailbox as mbox
- **Import** old mail from an mbox (Google Takeout), a single `.eml` or a zip of `.eml` files, with upload progress, pause/resume and duplicate-safe re-runs
- **Team triage** for shared mailboxes: assign a conversation to a member, keep internal notes beside it with `@mentions` that reach the person, and find your work under **Assigned to me**
- **Scheduled point-in-time snapshots** of every mailbox, configurable from Advanced → Backups, with an in-app merge restore and a downloadable ZIP; an **activity log** covers settings, filters, imports, exports, downloads and failed admin actions, with filters and CSV/JSON export
- Installable app with new-mail, snooze and approval notifications, offline reading and swipe actions on phones
- Light, dark or follow-the-OS theme, picked from the top bar and remembered per browser
- Admin page at `/admin` for domains, mailboxes and members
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

## Docs

- [Deploying](docs/deploying.md): setup, limits, backups
- [Development](docs/development.md): code layout, local dev, tests, the demo
- [Using the mailbox](docs/using.md): actions, search operators, snooze, filters, contacts, extensions, the installed app, shortcuts
- [Extensions](docs/extensions.md): the six optional features and how to turn them on
- [How it works](docs/architecture.md): receiving, sending, safe rendering, security
- [AI Assistant](docs/ai-assistant.md): providers, keys and prompts for the AI extension
- [MCP server](docs/mcp.md): use mail from Claude Code, Cursor and other MCP clients
- [API](docs/api.md): HTTP endpoints
- [Agent skills](skills/README.md): install the project and extension skills with `npx skills add`

## Stack

React 19 + React Router (framework mode) · Tailwind v4 + shadcn/ui · TanStack Query · Hono + Zod · Durable Objects (SQLite) + Drizzle · R2 · Vitest in the Workers runtime.

## License

Apache 2.0
