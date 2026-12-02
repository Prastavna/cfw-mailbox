# Changelog

Every release is tagged `v<version>`, and the tag matches `package.json` and
`shared/version.ts`. Advanced → **Update** compares the running build with the
latest release here, so this file is where to say what changed.

To publish an **advisory** — a security fix, or a bug that could lose mail —
put `<!-- cfw-mailbox:security -->` anywhere in the release body. The dot beside
Advanced turns red and the panel calls it a security update. Use it sparingly:
an advisory is the reason someone updates on a Sunday.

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
