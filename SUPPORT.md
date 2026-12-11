# Support

## Where to ask

- **Questions, bugs and ideas:** open a GitHub issue. Use the bug or feature
  template.
- **Security problems:** follow [SECURITY.md](SECURITY.md). Do not open a public
  issue.
- **Setup and operation:** read [Deploying](docs/deploying.md) and
  [Development](docs/development.md) first.

## What to include in a bug report

- the version from `GET /api/health`, or the release tag;
- the browser and operating system;
- the deployment shape: Cloudflare Access on or off, and one hostname or a
  custom domain;
- the route or UI action, and the mailbox role involved (owner, member, viewer,
  API token);
- the steps to reproduce, the expected result and the actual result;
- the smallest useful log excerpt or screenshot.

Never include real mail, credentials, tokens, webhook secrets or other people's
data. Reproduce against your own deployment or the static demo, which uses
invented mail.

## Response

This is a community project. Maintainers answer when they can. A security report
follows the response expectation in [SECURITY.md](SECURITY.md). A normal issue
has no guaranteed response time.

## Out of scope

IMAP, SMTP, JMAP, PGP, S/MIME, CardDAV, CalDAV and localization are not part of
1.0. See the [README](README.md#out-of-scope).
