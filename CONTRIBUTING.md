# Contributing

Thanks for helping. This project is one Cloudflare Worker, one deployment and one
repository. Keep changes inside those boundaries.

## Setup

You need:

- Node.js 24 or later (`.nvmrc` pins it) and pnpm 12 or later.
- A Cloudflare account only for real sending, Access or Workers AI. Local
  development works without one.

```bash
pnpm install
pnpm dev
```

`pnpm dev` signs you in as `dev@example.com`, an admin, on `localhost`. Sending
is simulated. See [Development](docs/development.md) for the layout, the demo and
the test harness.

## Checks

Run the same checks as CI before you open a pull request:

```bash
pnpm run check:isolation
pnpm run check:version
pnpm run lint
pnpm run typecheck
pnpm test
pnpm run build
pnpm run check:build
pnpm run build:demo
pnpm test:e2e
```

`pnpm run check:build` removes local secret files from `build/` and fails if one
remains. Never commit a real secret; `.dev.vars` stays ignored.

## Style

- TypeScript is strict. Follow the shape of the file you change.
- `oxlint` decides style. Do not add a formatter or a new dependency without a
  reason in the pull request.
- Use ASD-STE100 in docs: short sentences, active voice, one idea per sentence.
- Docs and examples use `example.com`, `example.test` or `localhost`. Never add a
  production hostname, a second deployment host or a link to another repository.
- Add or update tests for behaviour you change. A bug fix needs a test that
  fails before the fix.

## Commits and pull requests

- Keep one focused change per commit. Use an imperative subject, for example
  `fix(webhooks): retry a timed-out delivery`.
- Stage explicit paths. Do not sweep in unrelated files.
- Do not rewrite history on `main`.
- Do not add an AI tool as a co-author. Do not add `Co-authored-by:` lines for
  OpenCode or any other assistant.
- A pull request should say what changed, why, how you tested it, and what could
  break. Link the issue when one exists.
- Never include real mail, credentials, tokens or customer data in a pull
  request, a test fixture or a screenshot.

Security problems go through [SECURITY.md](SECURITY.md), not a public issue.

## License

The project is Apache-2.0. By contributing, you agree that your contribution is
licensed under the same terms. See [LICENSE](LICENSE).

## Releases

Releases follow [Development → Releases](docs/development.md#releases) and the
[Release 1.0 checklist](docs/release-1.0.md). In short: update `CHANGELOG.md`,
set the same version in `package.json` and `shared/version.ts`, run the checks,
then push a `v<version>` tag on `main`. The `Release` workflow publishes it with
the repository `GITHUB_TOKEN`.
