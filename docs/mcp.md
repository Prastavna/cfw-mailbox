# MCP server

`/mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) endpoint. AI tools such as Claude Code, Cursor, Zed and other MCP clients can list, search, read, draft and send mail in any mailbox the signed-in user can open — with the same access checks as the web app.

## Authentication

Two ways in:

- **Bearer token (command-line clients).** Set the secret `MCP_TOKEN` to a long random string, and optionally `MCP_USER_EMAIL` to say who it acts as (it defaults to the first address in `ADMIN_EMAILS`). Clients send `Authorization: Bearer <token>`. Because it acts as an admin, the token can reach every mailbox; treat it like a password and rotate it if it leaks.
- **Cloudflare Access.** Without a bearer token, `/mcp` uses the normal Access identity. This is what a browser-based MCP client gets. Access *service tokens* don't carry an email, so CLI clients should use `MCP_TOKEN` instead.

`/mcp` is never open: either a valid bearer token or a valid Access identity is required. Requests are rate-limited per user, and read-only viewers get the same restrictions as in the app (read and search only).

Local development needs neither: `pnpm dev` signs you in as `DEV_USER_EMAIL` on localhost, so `http://localhost:5173/mcp` works with no header.

## Configuring a client

Claude Code:

```bash
claude mcp add --transport http cfw-mailbox https://mail.example.com/mcp \
  --header "Authorization: Bearer $MCP_TOKEN"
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
| `search_threads` | Gmail-style search (`from:`, `subject:`, `has:attachment`, `after:`, …) |
| `get_thread` | A whole conversation, oldest first; `includeHtml` for the original HTML |
| `list_labels` | Labels with unread and total counts |
| `create_draft` | Save a draft, optionally as a reply in an existing conversation |
| `update_draft` | Change a draft |
| `send_draft` | Send a draft now, or schedule it with `at` (ISO 8601) |
| `send_email` | Create and send in one step; `at` schedules it |
| `modify_thread` | Archive, trash, spam, read, star, mute, or apply a label |
| `list_blocked_senders` | The addresses and domains this mailbox blocks |
| `block_sender` | Block an address or whole domain; its mail goes to Spam |
| `unblock_sender` | Remove one entry from the block list |

Every tool that takes a mailbox accepts either its ID or its address (e.g. `hello@example.com`).

Sending still goes through the mailbox's undo-send delay: `send_draft` and `send_email` answer `queued` (or `scheduled`) and the message leaves shortly afterwards. Nothing here bypasses access checks, viewers, filters or storage limits.
