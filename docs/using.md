# Using the mailbox

## Actions and undo

Every action is a label change, as in Gmail. Archive removes `INBOX`; Delete adds `TRASH`; Report spam adds `SPAM`; read and unread toggle `UNREAD`. Star and unread apply to the newest message only; everything else applies to every message in the thread. The server answers with exactly which labels changed on which messages, so **Undo** sends that change back reversed and restores the previous state precisely. `SENT`, `DRAFT` and `OUTBOX` are managed by the server and can't be changed by hand.

Marking a conversation as important puts it in the **Important** folder, turns its importance arrow amber in the list (every row has the arrow, in grey until then — click it to toggle), and shows an **Important** chip in the conversation's header.

Labels live in the sidebar. A name with `/` nests it, as in `Work/Clients/Acme`: the parent appears on its own, indented children sit beneath it, and the parent's unread and total counts include the conversations on its nested labels. Renaming a parent renames everything under it; removing one removes its whole subtree, but never the conversations. Up to three levels are allowed and the search box matches the full name (`label:Work/Clients`).

To take mail out of the app, tick conversations in the list and open **More actions**: **Export as .mbox** gives one file that Thunderbird, Apple Mail and most migration tools import, and **Export as .zip of .eml** gives one file per message. A single message's **More** menu has **Download .eml**. Up to 500 conversations can be exported at once. As with **Download all mail** in Settings, received mail is exported byte for byte, mail sent from here is rebuilt from what's stored, and unsent drafts are left out.

## Reading

Click a conversation to open it, as in Gmail. A very long conversation opens at its newest 50 messages; **Load earlier messages** at the top fetches the next page. The split-view button at the right of the list toolbar can keep the conversation list on screen instead: **Vertical split** puts it beside the open conversation and **Horizontal split** puts it above. Drag the divider between the panes to resize them; it stops at a sensible minimum and maximum, remembers its place, and a double-click returns it to the default. The split choice is remembered in this browser; below 1024 pixels wide the app shows one screen at a time. Secondary folders (**Important**, **Scheduled**, **All Mail**, **Spam**, **Screener** and **Trash**) wait under **More** in the sidebar, which unfolds on its own when you open one of them.

A message with a `.ics` calendar invitation shows a card above its body: the event, when it is in your own timezone, where, who invited you and their note. Recurring invitations show the first occurrence, a **Repeats** label and the next few occurrences. **Add to Calendar** saves the first occurrence to your personal Calendar extension (turn that on from the 9-dot menu first), and remembers the invitation so the same event isn't saved twice. **Accept**, **Maybe** and **Decline** open a reply to the organizer with a proper iCalendar response attached; review the message and send it as usual. A cancelled invitation is marked and can't be added. The Calendar page can import and export `.ics` files.

## Search

Each mailbox keeps an SQLite FTS5 index (subject, sender, recipients, body text, attachment names) that triggers keep in step with every insert, edit and delete. Words match as prefixes, ignoring case and accents; `"quoted text"` matches an exact phrase. Results are conversations with at least one matching message, newest first. Spam and Trash are left out unless you ask for them.

| Operator | Example |
|---|---|
| words, `"phrase"`, `-word`, `OR` | `budget "launch plan" -draft`, `invoice OR receipt` |
| `from:` `to:` `cc:` `bcc:` `subject:` `filename:` | `from:alice@acme.com`, `subject:"Q4 plan"`, `filename:pdf` |
| `in:` | `inbox` `sent` `drafts` `scheduled` `starred` `important` `muted` `spam` `screener` `trash` `anywhere`, or a label name |
| `assigned:` | `assigned:me`, `assigned:none`, `assigned:any`, `assigned:sofia@example.com` |
| `label:` | `label:receipts`, `label:"travel plans"` (or `travel-plans`), `label:Work/Clients` (nested labels use the full path) |
| `is:` | `unread` `read` `starred` `important` `muted` |
| `has:` | `attachment`, `userlabels`, `nouserlabels` |
| `after:` `before:` | `after:2026/10/01 before:2026-11-01` (your local dates) |
| `newer_than:` `older_than:` | `newer_than:7d`, `older_than:1y` (`d` `w` `m` `y`) |
| `larger:` `smaller:` | `larger:5M`, `smaller:100K` |

The search box has an options panel that builds these for you.

## Writing

Compose like Gmail: rich text, attachments, a signature, and drafts that save themselves. If the same draft is open in two windows, the second save is refused rather than overwriting the first; the window says **Draft changed elsewhere**. **Send** goes out at once (or after the undo-send delay set in Settings). The arrow beside it opens **Schedule send**: pick tomorrow morning, tomorrow afternoon, Monday morning or any date and time, or choose **Send and archive** to file the conversation away as the reply goes out. A scheduled message waits under **Scheduled** in the sidebar and goes out through the mailbox's alarm. Open it to edit: the schedule is cancelled and it becomes a draft again. **Undo** in the toast cancels the schedule.

If the message says it has an attachment ("please find attached", "the enclosure") but nothing is attached, sending asks first: **Attach a file**, **Send anyway**, or **Keep editing**.

### Mail merge

**Mail merge…** in the arrow beside Send sends the same message to a group or a pasted list, once per person. The subject and body are the template: `{{name}}`, `{{first}}`, `{{email}}` and `{{company}}` are filled in for each recipient, and the dialog shows a preview for the first one. The first five go out at once, then five more about every 30 seconds; **Scheduled** shows the running merge and **Stop remaining** cancels whatever hasn't gone. Each copy is an ordinary sent message in its own conversation, so replies come back separately. The draft you were writing is discarded once the merge starts.

### Aliases, catch-all and the From line

A mailbox can answer at more than one address. An admin adds **aliases** under **Manage mailboxes**: extra addresses on a domain this install serves that deliver to the same mailbox, with all its mail, labels, filters and settings. Each alias can have its own **display name**, used on mail sent from it (empty means the mailbox's name); replies delivered to an alias start from it automatically. A domain can also have one **catch-all** mailbox: mail to an address with no mailbox or alias on that domain lands there instead of being rejected. The catch-all is set per domain on the same admin page. Without one, an unknown address is still refused, which is what most deployments want.

When a mailbox has aliases, the composer shows a small **From** menu above the recipients. It lists the mailbox's own address and its aliases; the choice is saved with the draft and used when the message goes out, with the mailbox's display name. Replying to mail that arrived at an alias starts with that alias selected; new messages start from the address chosen under **New messages start from**, and otherwise from the mailbox address. An alias can be removed at any time, but a draft still holding it as its From can't be sent until you pick another address.

**Settings → General → Alias identities** gives each alias your own writing identity. Choose **New messages start from** one of the mailbox's addresses; replies still follow the address a message arrived at. An alias can keep its own signature (or use the mailbox's, or none at all) and an optional **Reply-To** address, which is added to mail sent from it and shown in the Sent copy. These choices belong to you: in a shared mailbox each person can keep a different signature, default From and alias identity, and the other mailbox settings stay shared. The alias's display name still comes from *Manage mailboxes*. Removing an alias forgets its identity and clears it as the default if it was one.

Attachments open in a preview first: images, PDFs and plain text (HTML, SVG and anything scriptable is never rendered, only downloaded). **Download all** puts every attachment of a message in one ZIP.

The printer button in a conversation's toolbar prints the loaded conversation: headers, sanitised bodies and the attachment names. A thread longer than 50 messages prints what is on screen unless you load its earlier pages first.

## Delivery status in Sent

A sent conversation shows a small mark beside its date in **Sent**: a clock while it waits, one tick when it was handed to Email Service, two ticks when the receiving server accepted it, an eye once it was opened, a link when a tracked link was followed, and an amber warning if it bounced, was rejected, failed, or was marked as spam. The mark says **Delivered** and **Marked as spam** only when provider delivery events are configured ([Deploying](deploying.md#delivery-events)); without them the mark stops at the app's own sends and inbound reports. Hover (or focus) the mark for a sentence saying which. Other folders never show it.

Open a sent message and the **Delivery** line under the recipients expands into the timeline: queued, sent, delivered, opened, clicked, bounced or an attachment download, with the time, the recipient a bounce names, the diagnostic the server gave, and any links that were followed. Received mail has no Delivery line.

Bounces are read from the delivery reports servers send back. A permanent failure (`5.x.x`) shows as **Bounced**; a temporary one (`4.x.x`) shows as **Temporary bounce**. The report itself stays in the Inbox like ordinary mail.

## Analytics

**Analytics** (in the sidebar, beside Contacts) summarises the last **7, 30 or 90 days** for this mailbox. The range buttons in the header switch the window, and **Refresh** re-runs it; the last day is today, so it is always partial.

**Groups** on the Contacts page are mailing lists: give one a name and add people from your contacts or type their addresses. Writing to a group is one click from its row, or type its name in a recipient box and pick it from the suggestions; its members become ordinary recipient chips, so you can remove one before sending. A list can have 200 members and a message still stops at 50 recipients. Importing a `.vcf` turns each card's `CATEGORIES` into groups, and exporting writes them back, so lists move with your contacts.

- **Overview** — sent, delivered, bounced, opened, clicked and received counts; a daily chart you can switch between **Mail** (sent and received) and **Engagement** (opened and clicked); and delivery, bounce, open and click rates. Open and click rates are measured against delivered mail when there is any, and against sent mail otherwise.
- **Engagement** — opens and clicks with both rates, plus one row per sent message (subject, sent date, delivery status, opens, clicks, last engaged) and a table of tracked links people followed.
- **Inbound** — received mail per day, a folder breakdown (Inbox, Spam, Screener, Trash, Archive), SPF/DKIM/DMARC verdict counts, and the top senders and recipients. Top recipients show the address the envelope actually reached, so aliases and catch-all traffic are visible.
- **Usage** — the mailbox's total messages, message bytes, attachments and database size, with a bar against the storage limit, plus how much was sent and received in the window. The Storage section also shows how much the kept snapshots take in R2.

The figures are local to this mailbox: they come from its own message and delivery tables, so an open counts only when the tracking pixel here was fetched, and a bounce counts only when a delivery report came back. Cloudflare's own confirmation of a send and DMARC aggregate reports are **not** included, and a mailbox that has never used Open Tracking will show no opens. See [API](api.md#analytics) for the exact cohorts and response.

## API tokens and agent send approvals

An admin creates **API tokens** under **Advanced → API tokens** (the Advanced item is at the bottom of the sidebar). Each token has a name, acts as one person's email, and carries only the scopes you tick: read mail, send, edit drafts, organise (labels, filters, blocked senders, imports), manage mailbox settings and outbound forwarding, manage webhooks, or administer. You can also limit it to a few mailboxes. The secret (`ttk_…`) is shown once, in a dialog with a **Copy** button; the list afterwards shows only the name, scopes, mailboxes, when it was created, when it was last used and whether it expires. **Revoke** stops it immediately.

A token's send follows the mailbox's **Settings → General → API token sends** choice:

- **Wait for my approval** (the default): the message waits under **Approvals** (below Drafts in the sidebar) instead of going out. Every recipient must be in the allowed-recipients list — an address such as `person@example.com`, or a whole domain such as `@example.com` — for it to send straight away.
- **Only save drafts**: tokens can add to Drafts but can't send.
- **Send automatically**: tokens send as a person would.

Approvals shows what is waiting: recipients, subject, body and attachment names. **Approve and send** sends the draft exactly as stored, **Edit** opens it in the composer (saving your changes back to the same draft), and **Reject** discards it. The decision is always a person's: a token can't approve its own send, even an admin one. If someone deletes the draft, the approval is marked rejected.

People using the app are never held: their own sends go out as usual.

## Webhooks and the event stream

Admins build integrations under **Advanced → Webhooks**. An endpoint has a name, an `https://` URL and any of seven events: mail received, mail sent, delivery failed, bounced, opened, clicked, or a token's send waiting for approval. Leave the mailbox list empty to follow every mailbox, or tick the ones it should hear about.

Creating an endpoint shows its signing secret once. Copy it into your service and verify `X-Mailbox-Signature` before trusting a request; **Rotate secret** issues a new one (the old one stops verifying immediately). **Send test** makes one real request so you can see the answer, and **Deliveries** lists the newest attempts with the response status, the attempt count and the next retry time. A failed delivery can be retried by hand.

Deliveries are retried after 1 minute, 5 minutes, 30 minutes, 2 hours and 6 hours. If an endpoint fails 20 attempts in a row over at least 12 hours, it turns itself off so the queue cannot grow forever; fix it and switch it back on. The receiver should treat the event's `id` as an idempotency key, because a retry sends exactly the same body.

For a live feed rather than callbacks, `GET /api/events` is a Server-Sent Events stream of the same events (a script or agent can use an API token with `mail:read`). It replays the last 24 hours and resumes from `Last-Event-ID`; see [API](api.md#webhooks).

## Importing old mail

**Advanced → Import** copies mail from another provider into this mailbox. Choose a Google Takeout or Thunderbird **.mbox**, a single **.eml**, or a **.zip** of .eml files. The file uploads in 8 MB parts with a progress bar, then the mailbox reads it in the background: you can close the page, and the job keeps going. Up to 2 GB per file; a ZIP is capped at 64 MB because it is read whole.

Every message is kept with its original date, sender, recipients, labels, read/starred state and attachments. `X-Gmail-Labels` from Takeout (and this app's own `X-Mailbox-Labels` from an mbox export) sets Inbox, Sent, Drafts, Spam, Trash, Starred, Important, Gmail's categories and your label names; labels that don't exist here are created. Imported conversations thread by Message-ID, so they join each other but never by a matching subject.

Duplicates are safe: a message already in the mailbox (by Message-ID, whether imported or delivered normally) is left alone, so importing the same file twice adds nothing. Messages over 25 MB are skipped, as is anything in a ZIP that isn't an .eml file, uses an unsafe path or is encrypted. Filters, the Screener, vacation replies, notifications and webhooks never run for imported mail, and imported conversations don't appear as new mail.

The **Imports** list shows each job's counts and errors, with **Pause**, **Resume** and **Cancel**. Pausing stops after the current message; cancelling also removes the uploaded file. A full mailbox stops the job with an error until you free space and import again.

## Update

**Advanced → Update** (administrators only) shows which release this build is, and whether GitHub has a newer one. When there is a newer one, a small dot appears beside **Advanced** in the sidebar — red when the release is marked as a security or mail-loss advisory. Opening the page clears the dot for that release, whether or not you update; the panel keeps saying you are behind until you do.

The panel shows the running version, the latest release and its notes, with a link to the release. **Check again** asks GitHub immediately; otherwise the answer is reused for six hours. The check is the only request the app makes for itself, and it sends nothing but the version — an operator can switch it off with `UPDATE_CHECK=off` ([Deploying](deploying.md#update-check)).

## Organising

- **Snooze** hides a conversation from the Inbox until a time you pick (presets or any date and time) and shows it under **Snoozed**. When the time comes, the mailbox's Durable Object alarm puts it back at the top of the Inbox, unread. A new message in the conversation, or moving it to the Inbox, Trash or Spam, ends the snooze early.
- **Mute** a conversation (`m`, or More → Mute): new messages in it skip the Inbox and notifications, and stay archived. Unmute to let later replies through; mail that arrived while muted stays out of the Inbox, as in Gmail.
- **Filters** are searches (same syntax as the search box) run on each message as it arrives: skip the Inbox, mark as read, star, mark as important, apply a label, delete, **assign the conversation to a member**, **never send it to Spam**, or **forward a copy** to an address. Rules run in the order shown: editing a rule changes both its search and its actions, a paused rule keeps its place without matching, and the arrows move a rule up or down. Assignment fills only a conversation that has no owner, so a reply doesn't take work away from the person already on it; the first matching rule that names someone wins, and the new owner gets the same notification a manual assignment does. A forward is a real message sent from the mailbox (with the original text or HTML and its attachments), so a failed forward is logged and never holds up the delivery; addresses on this deployment are skipped so a forwarding rule can't loop. **Never send it to Spam** rescues mail that failed authentication, but never a sender you explicitly blocked. **Create filter** in the search options panel starts one from your search, and a new filter can also be applied to the conversations already there (that applies its label changes and fills unowned conversations, but never forwards old mail or sends notifications for a backfill). **Test** shows how many conversations the rule matches, and a few subjects, before you save it.
- **Vacation responder** (Settings → Vacation) replies to incoming mail between optional first and last days, at most once per sender every 4 days and at most 20 replies an hour. By default it answers only saved contacts and people you've written to; you can widen that. It never answers mailing lists, bulk mail, bounces, no-reply senders or other auto-replies, and its replies carry `Auto-Submitted: auto-replied`. A banner shows while it's on, with **End now**.
- **Contacts** (in the sidebar) is the mailbox's address book, shared by everyone who can open the mailbox. Save people with a name, several email addresses, a phone number, a company and notes. You can save a sender from a message's **More** menu, or from **Other contacts**, which lists everyone you've written to or heard from who isn't saved yet. Import and export use vCard (`.vcf`) files, so contacts move to and from Google Contacts, Apple Contacts and Outlook. On import, a card that shares an address with a saved contact fills in that contact's blanks instead of making a duplicate. When you write, the To/Cc/Bcc boxes suggest saved contacts first, under their saved names, then the people you write to most. A vacation responder limited to contacts answers saved contacts as well as people you've written to.
- **Spam filtering** is deliberately simple and local. Mail from senders that fail authentication (DMARC failed, or SPF failed and DKIM didn't authenticate either) is filed as Spam on arrival; the setting is under Settings → General. You can also **block a sender** from a message's More menu (or in Settings), by address or whole domain. A warning sits above messages that were blocked or failed authentication, with a **Block sender** button. Spam filtering is not a substitute for a full anti-spam service: it never inspects the body.
- **Screener** (Settings → General → **Screen first-time senders**) holds mail from people you have never written to. It waits under **Screener** in the sidebar instead of the Inbox, with no notification, until you choose **Allow** (the backlog moves to the Inbox and later mail comes straight through) or **Block** (the backlog moves to Spam and the sender is added to your blocked list). People in your address book, anyone you have sent mail to, an existing conversation, your own aliases, other local mailboxes, bounces and no-reply senders are never screened. A newsletter or list message is still screened unless its sender is known, because those headers are written by the sender; a screened reply that joins an existing conversation doesn't hide that conversation from the Inbox. Filters still run on screened mail, so a filter that deletes or archives it wins. Turning the setting on does not move mail that is already there, and turning it off leaves screened mail where it is.
- **Trash and Spam** are emptied automatically: a message is deleted for good, with its files in R2, 30 days after it was moved there. **Empty Trash** / **Empty Spam** in the list's toolbar deletes everything there now.
- **Retention** in Settings → General → Storage cleans up old mail by age. Choose when conversations leave the Inbox (archive) and when they move to Trash, and keep starred conversations if you like. The age follows the newest message in the conversation, so active threads stay put; snoozed conversations, drafts, Trash, Spam and the Screener are never touched. **Preview** says how many conversations and how much mail a rule would move before you save it, **Clean up now** applies the saved rule immediately, and otherwise it runs daily in the background. Trash is still emptied after 30 days.
- **Select all** first covers the conversations on screen. When a folder has more, the banner offers **Select all N in <folder>**, and the toolbar actions then apply to the whole folder at once. Those folder-wide actions are not undoable, unlike a normal selection.

## Extensions

Six optional features are off until you turn them on from the 9-dot menu at the top right. They belong to you, not to a mailbox, and turning one off keeps its data. Each has a short guide in [Extensions](extensions.md).

- **AI Assistant** — summarise a conversation, write or rewrite in the composer, or ask your inbox a question. It can only read, and each user brings a provider key or uses Workers AI.
- **Open Tracking** — add a hidden image and link redirects to a message you choose to track, then see when it was opened or a link was followed. Proxies and image blocking make the open count approximate.
- **Templates** — save messages you send often, then insert one in the composer with `{{name}}`, `{{first}}`, `{{email}}` and `{{company}}` filled in.
- **Follow-ups** — set a reminder when you send; the Follow-ups page shows what's due and what has been answered.
- **Unsubscribe** — use the sender's own unsubscribe link from the conversation header, with true one-click where they offer it.
- **Calendar** — keep a personal month of events, with an optional mini month at the bottom of the sidebar.

## Shared mailboxes

An admin can give someone access to a mailbox as **Owner**, **Member** or **Viewer**, and an owner can manage that list in Settings → **People with access**: add a person, change a role, or remove them. The server refuses to remove or demote the last owner. Owners and members can send, change labels and edit the mailbox's shared settings. A **Viewer** is a read-only delegate: they can open and search mail, preview attachments, use the read-only AI assistant and change their own device settings (notifications, offline mail), but every change to the mailbox itself — sending, archiving, starring, labels, filters, contacts, settings — is refused by the server, not just hidden in the interface.

When more than one person can open a mailbox, it also gets **team triage**. The header of a conversation has **Assign**: pick a member and the conversation belongs to them, shown as a small initial in the list and collected under **Assigned to me** in the sidebar (and in the **All inboxes** folder menu). Anyone can take an unassigned conversation, move it to a colleague, or clear it. **Notes** sits beside Assign: plain-text notes with who wrote them and when, where you leave context that isn't part of the email, such as "refund approved, waiting for the bank". Start typing `@` to name a teammate: they are highlighted in the note and get a notification. Owners and members see and write notes; a viewer sees the assignee but not the notes, so a viewer can't be mentioned. A note can be deleted by its author or a mailbox owner. Search understands `assigned:me`, `assigned:none`, `assigned:any` and `assigned:someone@example.com`, and an assignment change appears in the activity log. Removing someone from the mailbox, or making them a viewer, returns their conversations to the unassigned pool. Notes and assignment are mailbox data, not mail, so they are left out of mbox exports and mailbox snapshots.

**Manage mailboxes** opens with a **Setup** checklist: Access, administrator, encryption key, R2, queue, domain, mailbox, receiving mail, sending mail, and the optional delivery events and tracking. It turns green only when a real message has arrived or gone out, so it confirms the whole path. The page also shows each domain's health, **Backup and restore**, the activity log, each mailbox's **Display name**, which you can edit there, and **Delivery events**. The last one can create one Email Service event subscription per sending domain when the deployment sets `EVENTS_SETUP_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`; otherwise use the Cloudflare dashboard. A directory backup is one JSON file of domains, mailboxes, aliases, members and webhooks, not the mail itself; restoring merges, and a dry run first says what would be added.

Administrators are global. On `/admin`, the **People** section lists everyone with a mailbox role, an administrator entry, an API token or personal settings, with their mailboxes and roles. An administrator can grant or revoke administrator access there. An `ADMIN_EMAILS` entry stays an administrator and has no revoke button. A mailbox owner who is not an administrator manages only that mailbox's members, in Settings.

Each mailbox in the list has its own **Back up now** and a list of point-in-time snapshots. A snapshot holds its messages plus settings, labels, filters, blocked senders, contacts and each person's writing identity, and one is taken automatically on the schedule set in **Advanced → Backups**, where you can also turn automatic snapshots off and choose how many successful ones to keep. **Restore** puts missing mail back without deleting anything newer, and reapplies those rules and identities. It is additive: it does not reset the read, star or label state of messages that already exist. **Download** gives you a self-contained ZIP you can keep off-site. The activity log records who changed what, filters by action, person, target and date, and downloads as CSV or JSON.

## Account and sign-out

The avatar menu shows who is signed in, switches between the mailboxes you can open, and links to **Account**. Account lists your email, whether you are an administrator, and your role on each mailbox. **Sign out** ends the Cloudflare Access session.

## On your phone and desktop

Mail is an installable web app. Chrome and Edge offer **Install** in the address bar (or Settings → This device → **Install**); on iPhone and iPad use Share → **Add to Home Screen**. Installed, it opens in its own window, and on phones you can swipe a conversation sideways to archive it (or, outside the Inbox, to delete it).

Settings → **This device** holds settings that are yours alone and only apply to the browser you're in:

- **All inboxes** (in the sidebar when you can open more than one mailbox) shows one inbox across all of them, with each conversation's mailbox beside it. Its search box searches every mailbox at once; pick a folder to browse Inbox, Assigned to me, All Mail, Starred, Sent, Spam or Trash across them. Open a conversation to act on it in its own mailbox.
- **Notifications** for this mailbox, even when Mail is closed: new mail that lands unread in the Inbox (not mail a filter archives, deletes or marks as read), snoozed conversations coming back, a conversation assigned to you, a note that mentions you, and an API token's send waiting under **Approvals**. Each event has its own switch on this device. Use **Send a test notification** to check it works. On iPhone and iPad, notifications only work in the installed app (iOS 16.4 or later).
- **Offline mail** keeps your newest 50 Inbox conversations, and everything you open, on this device, so you can read them without a connection. It refreshes every few minutes while you're online. Turning it off deletes what was saved, and signing in as someone else in the same browser starts afresh. Don't use it on a shared computer. Writing and other changes still need a connection.

### Keyboard shortcuts

On by default (turn them off in the `?` dialog; the choice is saved in the browser). They're ignored while you're typing or a menu or dialog is open.

| Keys | Action |
|---|---|
| `c` | Compose |
| `/` | Search |
| `?` | Show shortcuts |
| `g` then `i` `s` `t` `d` `a` | Go to Inbox, Starred, Sent, Drafts, All Mail |
| `j` / `k` | Older / newer conversation (moves the cursor in a list, opens the next one in a conversation) |
| `o` or `Enter`, `u` | Open conversation, back to the list |
| `x` | Select conversation |
| `s`, `e`, `#`, `!`, `b`, `m` | Star, archive, delete, report spam, snooze, mute |
| `Shift`+`i`, `Shift`+`u` | Mark as read, mark as unread |
| `r`, `a`, `f` | Reply, reply all, forward |

In a list, actions apply to the selected conversations, or to the one under the cursor.
