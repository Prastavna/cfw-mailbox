# Security policy

cfw-mailbox holds mail, identities and credentials, so security reports are welcome and taken seriously.

## Supported versions

Only the latest release is supported. Fixes land on `main` and in the next release; a release whose notes
carry the `<!-- cfw-mailbox:security -->` advisory marker appears as a red update in the app. If you run a
fork, update it before reporting a problem that a release already fixes.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting:

1. Open the repository's **Security** tab.
2. Choose **Report a vulnerability**.
3. Describe the issue with enough detail to reproduce it.

Please do **not** open a public issue, discussion or pull request for a security problem. If private
reporting is unavailable, contact the maintainers through GitHub without posting exploit details publicly.

Useful reports include:

- the version (`GET /api/health`) and deployment shape (Cloudflare Access on/off, custom domain);
- the affected route, header or UI action, and the mail role involved (owner, member, viewer, API token);
- a minimal reproduction, and what an attacker gains (read, send, delete, persistence, denial of service);
- whether the issue needs a signed-in user, an API token, or only a public URL such as `/t/` or `/c/`.

Never include real mail, real credentials or other people's data in a report. Test against your own
deployment or the static demo, which uses invented mail.

## What is in scope

- authentication and access control: Cloudflare Access verification, mailbox roles, API tokens and their
  scopes, agent-send approvals, WebSocket and SSE authorization;
- cross-tenant or cross-mailbox access, IDOR and enumeration through IDs or error messages;
- HTML mail rendering, attachment previews, `Content-Security-Policy` bypasses and stored XSS;
- SSRF through webhooks, reply webhooks or tracking links, including redirect and DNS edge cases;
- signature or token verification for open tracking, click tracking, webhooks and push;
- secret handling (`ENCRYPTION_KEY`, provider keys, webhook secrets, VAPID keys) and token storage;
- mail loss or corruption: accepting, filing, sending, importing or deleting a message incorrectly;
- denial of service that bypasses the rate limits, storage limits or request caps;
- dependency and CI supply-chain issues in this repository.

## Out of scope

- Cloudflare's platform, network or Access configuration, unless this app's code causes the weakness;
- Email Routing, Email Service, R2 or Durable Object outages;
- the static demo, which stores only invented data in the browser;
- spam content, phishing content, or mail a sender chose to send (report the sender's domain instead);
- reports that need physical access, a compromised browser, a compromised Cloudflare account, or an
  already-leaked secret;
- missing hardening headers on responses that are intentionally public and static.

## Operational expectations

Deployments should keep Cloudflare Access enabled, use a long random `ENCRYPTION_KEY`, keep
`TRACKING_SECRET` private, rotate API tokens and webhook secrets that may have leaked, and set
`UPDATE_CHECK=off` if the deployment may not contact GitHub. Delete unused API tokens and remove members
who no longer need access. See [Deploying](docs/deploying.md) for the full setup.

## Disclosure

Please give the maintainers a reasonable window to fix and release before publishing. Credit is given in
the release notes unless you prefer to stay anonymous.
