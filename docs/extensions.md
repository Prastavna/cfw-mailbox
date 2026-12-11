# Extensions

Six optional features live behind the **9-dot menu** at the top right. They are
off until you turn them on for yourself. An extension that is off adds nothing to
the interface and its API refuses requests, so the app is the same for everyone
who never opens that menu.

Settings belong to the person, not the mailbox: turn Templates on once and it
works in every mailbox you can open. Turning an extension off hides it but keeps
its data, so turning it back on restores what was there. Extensions never add
another host or domain to the deployment: their pages and routes are served by
this Worker.

When an extension is on, its page (if it has one) appears in the sidebar, and
its buttons appear in the composer or a conversation only where they apply. If
the server is missing something the extension needs (Open Tracking has no
`TRACKING_SECRET`), it stays offered but marked unavailable.

| Extension | Where it shows up |
|---|---|
| [AI Assistant](#ai-assistant) | Composer, conversation header, top bar |
| [Open Tracking](#open-tracking) | Composer switch, Sent delivery status, message timeline |
| [Templates](#templates) | Composer, sidebar page |
| [Follow-ups](#follow-ups) | Composer, sidebar page |
| [Unsubscribe](#unsubscribe) | Conversation header, sidebar page |
| [Calendar](#calendar) | Sidebar page, optional mini month |

## AI Assistant

Summarise a conversation, draft a reply from instructions, rewrite selected
text, or ask a chat question that searches and reads the open mailbox. Every
request starts with a click. Each user brings a provider and key (Anthropic,
OpenAI, Gemini or an OpenAI-compatible server), or uses the deployment's Workers
AI binding. Keys are encrypted before storage and never sent back to the
browser.

The assistant's tools are read-only: it can't send, delete or change mail. See
[AI Assistant](ai-assistant.md) for providers, models and how keys are handled.

## Open Tracking

Adds a 1×1 image to the HTML of a message you choose to track, and wraps its
links so a click is recorded too. It is off by default and opt-in per draft: the
composer's **Track opens and clicks** switch is saved with the draft, and a sent
conversation shows a delivery mark and a **Delivery** timeline: queued, sent,
delivered, opened, clicked or bounced.

The open count is approximate by design — privacy proxies may fetch images on
delivery, and many clients block them until the reader asks. The UI never says
“not opened”. No IP address or user agent is stored, only aggregate timestamps,
a count, and the links that were followed. A deployment can start new messages
from certain domains with tracking on; the sender can always turn it off.

Click tracking is best-effort too. A tracked link must reach this deployment so
the redirect can record the click and send the browser on. If the redirect is
blocked, the link does not work. Untracked links in the same message stay in
their original form and do not depend on this deployment. The public redirect
only ever sends a browser to an `http(s)` URL from a validly signed link. Links
in plain-text parts, the stored copy and the mbox export are never wrapped.

The pixel has to be reachable by recipients' mail clients. See
[How it works](architecture.md#open-tracking) and
[Open tracking and Access](deploying.md#open-tracking-and-access).

## Templates

Save a message you send often and insert it into a draft with one click. The
composer's **Templates** panel can save the message you're writing, or insert an
existing one; a template can fill in `{{name}}`, `{{first}}`, `{{email}}` and
`{{company}}` from the first recipient and their address-book entry. If the
draft has no subject yet, the template's subject is used.

The sidebar page lists, edits and deletes templates. A user can keep 100, and
the whole set is capped at 256 KB.

## Follow-ups

In the composer, **Follow up** sets a reminder for 2, 3 or 7 days after the
message is actually sent. The sidebar page shows what you're waiting on, what is
due, and conversations that have been answered since the reminder was set. You
can push a reminder back by 3 days, mark it done, or clear all answered ones.

A reply from anyone else doesn't remove the reminder, but it stops being
something to chase. Undoing the send removes the reminder with it. A user can
keep 200 follow-ups, and a reminder can be at most 400 days ahead.

## Unsubscribe

Open a newsletter and choose **Unsubscribe** in the conversation's header. The
server reads the newest received message's `List-Unsubscribe` headers and
offers the best option:

- an RFC 8058 one-click button, which POSTs `List-Unsubscribe=One-Click` to the
  sender's own link;
- otherwise the sender's unsubscribe page, opened in a new tab;
- otherwise the address the sender asks you to write to.

The sidebar page keeps the history of successful one-click requests. Nothing is
sent on your behalf from that page, and unsubscribing doesn't block the sender;
use **Block sender** for that. A read-only viewer can open a conversation but
can't send the one-click request.

## Calendar

A personal month with events (a title, an optional time and a note). It isn't
shared with the mailbox and doesn't sync anywhere. The same page can be opened
from the sidebar, and an optional mini month at the bottom of the sidebar shows
today's events and links into the full page. A user can keep 500 events.

A calendar invitation in a message can be read and saved here in one click; its
UID is kept, so the same event isn't added twice. Recurring invitations show the
first occurrence, a **Repeats** label and the next few occurrences. Answering
with **Accept**, **Maybe** or **Decline** opens a reply with an iCalendar
response attached. The page can import an `.ics` file and export all events as
one. A saved event keeps one occurrence; the calendar has no recurrence field.

## Adding an extension

Extensions are folders plus registry entries, and the types enforce the
entries. [Development](development.md#adding-an-extension) walks through the
server routes, the launcher tile, the optional composer/thread/page/sidebar
surfaces, and the static demo.
