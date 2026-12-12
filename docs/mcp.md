# MCP server

`/mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) endpoint. AI tools such as Claude Code, Cursor, Zed and other MCP clients can list, search, read, draft and send mail in any mailbox the signed-in user can open — with the same access checks as the web app.

## Authentication

Two ways in:

- **API token (recommended).** Create one in **Advanced → API tokens**, limited to the scopes and mailboxes you choose, and send `Authorization: Bearer ttk_…`. The token acts as the email it was created for; it needs `mail:read` to read, `mail:draft` to save drafts, `mail:send` to send, and `mail:organize` for label or block changes. Its sends follow the mailbox's approval rule (below).
- **Cloudflare Access.** Without a bearer token, `/mcp` uses the normal Access identity. This is what a browser-based MCP client gets. Access *service tokens* don't carry an email, so CLI clients should use an API token instead.

If the deployment sits behind Cloudflare Access, a command-line client needs **both** credentials. Access checks the request before the Worker sees it, so a bearer token alone is redirected to the sign-in page. Create an Access service token, add a **Service Auth** policy for it to the Access application, and send `CF-Access-Client-Id` and `CF-Access-Client-Secret` beside `Authorization: Bearer ttk_…`. Access lets the request through, and the Worker uses the bearer token for the person, scopes and mailboxes.

The original **`MCP_TOKEN`** still works: it is treated as an all-scope token labelled "Legacy MCP token", acting as `MCP_USER_EMAIL` (or the first admin), and is deprecated in favour of API tokens. Treat it like a password and rotate it if it leaks. Do not use it for new clients.

`/mcp` is never open: either a valid token or a valid Access identity is required. Requests are rate-limited per user, and read-only viewers get the same restrictions as in the app (read and search only).

## Send approvals

A token's send is not necessarily a send. When the mailbox's **API token sends** setting is **Wait for my approval** and a recipient is not in the allowed list, `send_draft` and `send_email` return

```json
{ "status": "pending_approval", "approvalId": "…", "mailboxId": "…" }
```

and nothing enters the Outbox. A person approves or rejects it under **Approvals** in the web app; there are no approve tools here, by design. With **Send automatically** (or an allowlisted recipient) the tools answer `queued`/`scheduled` as before, and **Only save drafts** makes sends fail with an error. Use `list_pending_sends` and `get_pending_send` to see what is waiting.

Local development needs neither: `pnpm dev` signs you in as `DEV_USER_EMAIL` on localhost, so `http://localhost:5173/mcp` works with no header.

## Configuring a client

Claude Code, with an API token from **Advanced → API tokens** (store it in `CFW_MAILBOX_TOKEN`):

```bash
claude mcp add --transport http cfw-mailbox https://mail.example.com/mcp \
  --header "Authorization: Bearer $CFW_MAILBOX_TOKEN"
```

Cursor (`.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "cfw-mailbox": {
      "url": "https://mail.example.com/mcp",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  }
}
```

## Tools

| Tool | What it does |
|---|---|
| `list_mailboxes` | The mailboxes you can open, with your role |
| `list_threads` | Conversations in a folder (`INBOX`, `SENT`, `SPAM`, `ALL`, …) |
| `search_threads` | Gmail-style search (`from:`, `subject:`, `has:attachment`, `after:`, `assigned:me`, …) |
| `get_thread` | A conversation, oldest first (newest 50 messages; `earlierCursor` with `before` for more); `includeHtml` for the original HTML |
| `list_labels` | Labels with unread and total counts |
| `create_draft` | Save a draft, optionally as a reply in an existing conversation |
| `update_draft` | Change a draft |
| `send_draft` | Send a draft now, or schedule it with `at` (ISO 8601) |
| `send_email` | Create and send in one step; `at` schedules it |
| `modify_thread` | Archive, trash, spam, read, star, mute, or apply a label |
| `list_blocked_senders` | The addresses and domains this mailbox blocks |
| `block_sender` | Block an address or whole domain; its mail goes to Spam |
| `unblock_sender` | Remove one entry from the block list |
| `list_pending_sends` | Sends held for a person's approval |
| `get_pending_send` | One held send with its draft body |
| `list_contacts` | Saved contacts for a mailbox, with `q` and `limit` |
| `list_contact_groups` | Mailing lists with member counts |
| `get_contact_group` | One mailing list and its members |
| `create_label` | Create a user label with an optional colour |
| `list_filters` | Filters with their enabled state and order |
| `create_filter` | Create a filter; forwarding a copy needs `mailboxes:manage` |
| `list_attachments` | Attachments on a message, with IDs, names, types and sizes |
| `get_attachment` | One attachment as text (`text/*`) or base64; at most 10 MB |
| `add_attachment` | Attach base64 bytes to a saved draft; needs `mail:draft` |
| `get_raw_message` | The stored raw message or a rebuilt `.eml`; at most 10 MB |

Every tool that takes a mailbox accepts either its ID or its address (e.g. `hello@example.com`).

`list_contacts`, `list_filters`, `get_attachment` and `get_raw_message` need `mail:read`. `create_label`, `create_filter` and the existing organise tools need `mail:organize` (and `mailboxes:manage` for forwarding). `add_attachment` needs `mail:draft`. The attachment and raw-message tools cap one response at 10 MB.

Sending still goes through the mailbox's undo-send delay: `send_draft` and `send_email` answer `queued` (or `scheduled`) and the message leaves shortly afterwards. Nothing here bypasses access checks, viewers, filters or storage limits.

If a client may retry after a timeout, pass `idempotencyKey` to `send_draft` or `send_email`. Repeating the call with the same key returns the first result (including its `draftId` for `send_email`) instead of sending again; a key that was refused is released so a corrected retry can succeed.
