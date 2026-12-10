---
trigger: model_decision
description: "Apply whenever editing plugins/, core-plugins.json, skills/, src/agent/ model providers or subagents, tests/fixtures/golden-data/, or merging a new upstream LearnHarness release."
---

# Plugins, In-App Models/Agents & Upstream Merge Rules

Read the relevant fork guide before editing:
- Plugins & test-runner security: `@docs/fork/plugins.md`
- In-app models, Gemini/Claude/ChatGPT guards & researcher wrap-up: `@docs/fork/models-and-agents.md`
- Upstream merge history, decisions & fork-edited upstream files: `@docs/fork/upstream.md`

## 1. Plugins & Upstream External `skills/`

- **Core plugins (`core-plugins.json`, `plugins/`):**
  - After any `npm ci` or plugin SDK change, `npm run plugins:setup` and `npm run plugins:build-core` must succeed.
  - **`plugins/coding-questions/`:** Preserve the fork's allow-listed child-process environment (`plugins/coding-questions/src/test-environment.ts` + `FORK (test environment)` hooks in `runner.ts`) stripping `LH_GATE_SECRET`, API keys, `LH_*`, and `NODE_OPTIONS` while keeping required POSIX/Windows system paths (`plugins/coding-questions/tests/test-environment.test.ts`).
  - **`plugins/flashcards/`:** Preserve the fork's disk-mtime reload edit in `plugins/flashcards/src/store.cjs` required by Cloud Sync v3 Flashcards sync.
- **Root `skills/` directory:** `skills/learnharness/` (end-user Python stdlib data reader, tested via `python3 -B -m unittest discover -s tests/skills -v`) and `skills/learnharness-plugins/` (bundled into `public/plugin-authoring/learnharness-plugins.zip` by `scripts/build-plugin-authoring.mjs`) are upstream external artifacts — never repurpose them for repo developer configs.

## 2. In-App Runtime AI Providers & Guards (`src/agent/`)

- **Zero factory default models:** LearnHarness is strictly BYOK / Bring-Your-Own-Subscription; unconfigured model slots fail closed (`503 models_not_configured`).
- **Gemini 3+ `thoughtSignature` guard (`src/agent/models.ts`):** Preserve `ensureGeminiFunctionCallSignatures` / `withGoogleSignatureGuard` (injects `"skip_thought_signature_validator"` when foreign signatures were stripped on model switch; `tests/gemini-thought-signature.test.ts`).
- **OpenAI & ChatGPT empty-reply hidden nudge (`src/agent/empty-reply-guard.ts`, `src/core/empty-reply.ts`):** Preserves transient one-shot `EMPTY_REPLY_NUDGE_TEXT` retry on empty foreground `stop` replies without persisting or syncing the nudge (`tests/empty-reply-*.test.ts`).
- **Researcher wrap-up (`src/agent/subagents/researcher.ts`, `pi-run.ts`):** Preserves `FORK (research wrap-up)` single tool-refusing wrap-up turn when a research job finishes without final text (`tests/researcher-wrap-up.test.ts`).
- **Model menu ordering (`components/settings/model-menu.tsx`):** Preserves grouping the four in-app Claude Code CLI aliases (`fable`, `haiku`, `opus`, `sonnet`) alphabetically at the bottom of model selectors.

## 3. Upstream Merge & Golden Fixture Discipline

- Mark every fork edit inside an upstream-owned file with `FORK (<topic>)` and keep `@docs/fork/upstream.md` accurate when adding or retiring fork edits in upstream files.
- Leave upstream docs outside `docs/fork/` (except generated `docs/plugin-api/`) untouched.
- **Never hand-edit `tests/fixtures/golden-data/`** (`tests/golden-fixtures.test.ts` pins production store readers against verbatim app records).
