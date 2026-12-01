# cfw-mailbox agent skills

Three skills for coding agents working on this repository:

- **`cfw-mailbox`** — project architecture, layout, conventions, commands and pitfalls. It also covers the extension system and the four extensions without a dedicated skill (Templates, Follow-ups, Unsubscribe, Calendar).
- **`cfw-mailbox-ai-assistant`** — the AI Assistant extension: providers, encrypted keys, streaming routes and UI.
- **`cfw-mailbox-open-tracking`** — the Open Tracking extension: pixel tokens, the public `/t/` route, counts and privacy.

The user-facing overview of all six is [docs/extensions.md](../docs/extensions.md).

Install them with the [skills CLI](https://github.com/vercel-labs/skills):

```bash
# See what this repository provides
npx skills add Prastavna/cfw-mailbox --list

# Install all three for Claude Code and OpenCode
npx skills add Prastavna/cfw-mailbox --skill '*' -a claude-code -a opencode

# Or install one
npx skills add Prastavna/cfw-mailbox --skill cfw-mailbox-open-tracking -a claude-code
```

From a checkout, use the local path:

```bash
npx skills add . --list
npx skills add . --skill cfw-mailbox -a claude-code
```

Skills are authored in `skills/<name>/SKILL.md`, a standard discovery location
for the CLI. `.agents/` and `skills-lock.json` are local installations and are
gitignored in this repository.
