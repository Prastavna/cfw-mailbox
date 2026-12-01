---
name: cfw-mailbox-ai-assistant
description: Work on the cfw-mailbox AI Assistant extension. Use for AI provider or model settings, encrypted API keys, Workers AI, prompt changes, streaming summarize/write/rewrite/chat routes, the AI settings dialog, composer assist, thread summaries, or AI tests.
license: Apache-2.0
---

# cfw-mailbox AI Assistant

An optional, per-user extension. Each user brings their own provider/key (or uses
the deployment's Workers AI binding). Nothing runs until the user enables it and
the configuration is complete.

## Key files

```
extensions/ai/routes.ts       /api/extensions/ai* and /api/mailboxes/:id/ai/*
extensions/ai/settings.ts     settings load/save, secret encryption, requireAiConfig
extensions/ai/models.ts       provider factories, model listing
extensions/ai/prompts.ts      summary/write/rewrite/chat prompts and thread formatting
app/components/extensions/
  AiSettingsDialog.tsx        provider, key, base URL, model, test connection
  ai/AskInbox.tsx             top-bar chat over the mailbox
  ai/ComposeAssist.tsx        compose-window writing and rewriting
  ai/ThreadSummary.tsx        summary card in a conversation
app/lib/extensions.ts         React Query hooks + streaming helper
shared/extensions.ts          AI_PROVIDERS, AiSettings, REWRITE_MODES, AI_LIMITS
test/ai.test.ts               scripted model tests
e2e/ai.spec.ts + fake-llm.ts  end-to-end tests against a local fake provider
```

## Data flow

1. **Settings** are per user in `registry.user_extensions` with id `ai`.
   `settings` holds provider/model/baseUrl/keyHint as JSON; `secret` holds the
   encrypted API key. `enabled` gates the UI and the routes.
2. **Saving** — `PUT /api/extensions/ai` merges the update. Switching provider
   clears the key and resets model/baseUrl to that provider's defaults. The key
   is sealed with `ENCRYPTION_KEY` and bound to the user's email
   (`secretContext`) via `workers/lib/crypto.ts`. The browser only ever sees
   `hasKey` and the last characters (`keyHint`).
3. **Readiness** — `isReady()` requires a model and any provider-specific
   requirements (key for Anthropic/OpenAI/Google; base URL for
   OpenAI-compatible). `requireAiConfig` throws a readable `HttpError` when the
   extension is off or incomplete.
4. **Requests** — `streamText` for rewrite/write/summarize returns plain text
   (`textResponse` waits for the first token so bad keys/models surface as
   errors); chat returns an AI SDK UI message stream. All accept the request's
   abort signal and use `maxRetries: 1`.
5. **Limits** — `AI_LIMITER` is 20 requests/minute/user. Every AI route calls
   `rateLimit` before doing work.
6. **UI** — hooks in `app/lib/extensions.ts` (`useExtensionReady("ai")`,
    `useAiSettings`, `useSaveAiSettings`, `useAiModels`, `useAiRun`,
    `streamAiText`). The composer's "Help me write" and the conversation's
    "Summarise" (button plus panel) are declared as surfaces in
    `app/components/extensions/registry.ts` and only rendered while
    `useExtensionReady("ai")` is true.

## Providers

`AI_PROVIDERS` in `shared/extensions.ts` defines label, key/base-URL needs,
default model, key URL and placeholder. Factories live in `extensions/ai/models.ts`:

- Anthropic, OpenAI, Google — key required.
- `openai-compatible` — base URL required, key optional; HTTPS, or HTTP only for
  localhost. Works with OpenRouter, Groq, Together, DeepSeek, Ollama, LM Studio.
- `workers-ai` — no key; uses the `AI` binding and is billed to the deployment
  account. It is always a remote binding, even in local dev.

Model IDs are free text; `GET /api/extensions/ai/models` can list them from the
provider once the configuration is saved. The dialog's **Load models** button
saves the provider/base URL/key it shows first, then lists, so a new
OpenAI-compatible setup never needs a model ID typed from memory.

## Routes

| Route | Purpose |
|---|---|
| `GET /api/extensions` | Extension tiles, including AI `enabled`/`ready` |
| `GET/PUT /api/extensions/ai` | Read/update settings |
| `GET /api/extensions/ai/models` | List the provider's models |
| `POST /api/extensions/ai/test` | Tiny generation to validate key/model |
| `POST /api/extensions/ai/rewrite` | Rewrite text (streams plain text) |
| `POST /api/mailboxes/:id/ai/summarize` | Summarize a thread |
| `POST /api/mailboxes/:id/ai/write` | Draft a message from instructions |
| `POST /api/mailboxes/:id/ai/chat` | Ask the inbox (UI message stream) |

The mailbox AI routes sit behind the normal mailbox role check. Viewers may use
the read-only AI routes; everything else remains blocked.

## Adding or changing a provider

1. Add the entry to `AI_PROVIDERS` in `shared/extensions.ts` (label, needs,
   default model, key URL, placeholder).
2. Add a factory case in `extensions/ai/models.ts` and make sure `listModels`
   handles it (or returns an empty list).
3. Check `isReady`, `saveAiSettings`'s provider switch, and
   `AiSettingsDialog` rendering for the new fields.
4. Add a scripted test in `test/ai.test.ts` if the provider needs special
   handling.

Use the installed AI SDK version's APIs (`ai`, `@ai-sdk/*`). Do not guess model
IDs; use the provider's current names.

## UI notes

- `AiSettingsDialog` saves before testing a connection; a successful test shows
  the provider's reply.
- **Load models** saves the form's provider/URL/key (not the model) and then
  lists the provider's models; the first model fills an empty Model field.
  Don't gate listing on a saved model or key — listing must work on first setup.
- If the server cannot store keys (`ENCRYPTION_KEY` missing), the dialog says so
  and only Workers AI is offered.
- `useAiRun` allows one request at a time and cancels on unmount.
- `ComposeAssist` works on the current selection or the whole body; empty output
  is an error, not a silent no-op.
- Thread summaries are rendered in a `SummaryCard` marked "Written by AI".

## Testing

- `test/ai.test.ts` uses `MockLanguageModelV4` from `ai/test` to script text and
  tool steps. It also verifies the key is encrypted at rest and never returned.
- `e2e/ai.spec.ts` uses a local fake OpenAI-compatible server
  (`e2e/fake-llm.ts`). AI settings belong to the single dev user, so the suite is
  serial and resets settings in `beforeEach`.
- The Worker cold-starts with the AI SDK bundled; test timeouts are raised in
  `vitest.config.ts`.

## Pitfalls

- Never log, return or store a plaintext API key. `AiSettings` only carries
  `hasKey`/`keyHint`.
- `ENCRYPTION_KEY` is optional. Without it, `canStoreKeys` is false and keys
  cannot be saved; Workers AI must still work.
- Changing `ENCRYPTION_KEY` makes all saved keys unreadable; users must re-enter
  them.
- Do not call the provider before `requireAiConfig` has checked `enabled` and
  readiness.
- Streaming errors can arrive as stream parts, not throws; `textResponse`
  handles that. Keep the first-token wait so invalid keys produce real statuses.
- The `AI` binding is remote and billed. Tests must not depend on it.
- Keep the AI routes' `maxRetries` low; provider rate limits are explained to
  the user by `describeAiError`.
