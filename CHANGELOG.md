# Changelog

Every release is tagged `v<version>`, and the tag matches `package.json` and
`shared/version.ts`. Advanced → **Update** compares the running build with the
latest release here, so this file is where to say what changed.

To publish an **advisory** — a security fix, or a bug that could lose mail —
put `<!-- cfw-mailbox:security -->` anywhere in the release body. The dot beside
Advanced turns red and the panel calls it a security update. Use it sparingly:
an advisory is the reason someone updates on a Sunday.

## [0.2.0] - 2026-12-02

Settings moves out of its dialog, the list exports what you select, and
importance is visible wherever the conversation is.

### Added

- **Settings** is a page above **Advanced** in the sidebar instead of a dialog.
  The tab and filter prefill live in the URL, so banners and "Create filter"
  link straight to the right tab. Read-only delegates still get the device-only
  view.
- **Export selected conversations** from the list's **More actions** menu, as
  one mbox or a ZIP with one `.eml` per message. A message's own menu downloads
  its `.eml`. Sent mail is rebuilt like the full export, drafts stay out, and
  the ZIP is streamed, so a large selection is never buffered whole.
- Important conversations show an amber arrow in the list and an **Important**
  chip in the conversation header, and clicking the arrow toggles the label.

### Changed

- The **More actions** menu is wider, so its items stay on one line.

### Fixed

- Clickable controls use a pointer cursor again; Tailwind v4's preflight had
  left buttons with the default cursor.
- `favicon.ico` comes from the app icon instead of the React Router starter
  logo.
- Marking a conversation important no longer shifts its sender, subject and
  body, because the arrow keeps its place in the row.

## [0.1.0] - 2026-12-02

The first tagged release. It adds a version to be behind, and a way to see it.

### Added

- `GET /api/health` reports the running `version`, and Advanced → **Update**
  shows the latest release, its notes and when this build was deployed.
- A dot beside Advanced in the sidebar when a newer release exists, cleared for
  that person once they open the page (whether or not they update). Advisory
  releases get a red dot.
- `UPDATE_CHECK=off` disables the GitHub check and its outbound request.

### Highlights at this tag

- Threaded mail with archive, labels, stars, snooze, search filters, undo and
  keyboard shortcuts; import from mbox, `.eml` and ZIP.
- Many users and domains on one Worker: per-mailbox owners, members and
  read-only viewers, aliases, and a catch-all mailbox per domain.
- Six per-person extensions: AI Assistant, Open Tracking, Templates,
  Follow-ups, Unsubscribe and Calendar.
- Scoped API tokens with send approvals, signed webhooks with delivery logs, and
  a live event stream.
- Analytics for the last 7, 30 or 90 days, and an mbox export for backups.
