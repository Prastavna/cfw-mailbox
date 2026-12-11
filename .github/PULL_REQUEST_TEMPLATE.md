## Summary

What changed and why?

## Tests

List the checks you ran. Tick what applies.

- [ ] `pnpm run check:isolation`
- [ ] `pnpm run check:version`
- [ ] `pnpm run lint`
- [ ] `pnpm run typecheck`
- [ ] `pnpm test`
- [ ] `pnpm run build`
- [ ] `pnpm run check:build`
- [ ] `pnpm run build:demo`
- [ ] `pnpm test:e2e`

## Checklist

- [ ] The change stays inside this repository and this deployment.
- [ ] No new host, domain or dependency without a reason in this description.
- [ ] No real mail, credentials or other people's data.
- [ ] Docs and tests are updated for the new behaviour.
- [ ] The commit has no AI co-author and no `Co-authored-by:` trailer for an AI tool.

## Breaking change

Does this change stored data, an API shape or `wrangler.jsonc`? If yes, describe
the upgrade and rollback path.
