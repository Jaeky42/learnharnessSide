---
trigger: glob
description: "Next.js 16.4.6 conventions, hexagonal ESLint import boundaries, CSS/desktop startup invariants, and generated plugin API rules."
globs: "app/**, components/**, src/**, lib/**, next.config.ts, proxy.ts, config.ts, instrumentation.ts, eslint.config.mjs"
---

# Next.js 16 & Core Architecture Rules

## 1. Next.js 16.4.6 Breaking Conventions

- **Read Next.js 16 docs before writing framework code:** Check `node_modules/next/dist/docs/` (`AGENTS.md`).
- **`proxy.ts` replaces `middleware.ts`.** Request gating, desktop API refusal, server-mode login redirects, sync lease write refusal, and non-credential UI marker cookies (`lh_server=1`, `lh_cloud=1`) live in `proxy.ts`. The exact upload routes `/api/plugins/<id>/documents/markdown` and `/api/attachments/markdown` skip body cloning and enforce `apiGate` inside their handlers on every method.
- **Dynamic per-machine state:** `app/layout.tsx` calls `await connection()` (`next/server`) so themes and disk settings are never baked at build time. All dynamic route `params` and `searchParams` are `Promise<...>` and must be `await`ed.
- **Turbopack file tracing (`config.ts` & `next.config.ts`):** Keep `/* turbopackIgnore: true */` on mutable runtime `path.resolve`/`path.join` calls (`DATA_ROOT`, `AUTH_FILE`, `LEDGER_FILES`) so Turbopack never sweeps user data or keys into `.next/standalone`. Never add a broad `dist/**/*` exclude to `outputFileTracingExcludes` in `next.config.ts` (it strips externalized `node_modules` packages such as `@earendil-works/pi-ai`).
- **Generated changes.** Check `AGENTS.md` and `next-env.d.ts` before and after running Next.js. Preserve the managed block and existing edits. Review unexpected changes by hunk and never restore an entire file just to discard generated changes.

## 2. Strict Hexagonal Import Law (`eslint.config.mjs`)

- `components/**` -> imports **only** `@/src/core` (`src/core/index.ts`).
- `app/**` -> imports **only** `@/src/core` and `@/src/server` (`src/server/index.ts`).
- `src/core/**` -> pure domain logic; **never** imports `src/agent`, `src/server`, or `src/store`.
- `src/agent/**` -> receives dependencies via factories/closures; **never** imports `src/server` or `src/store`.

## 3. UI, Storage & Plugin-API Gotchas

- **Desktop zero-request startup invariant:** Server-only UI must gate on `lh_server=1` (`useServerMode()`) and cloud-sync UI must gate on `lh_cloud=1` (`useSyncInUse()`) with zero extra requests on unpaired desktop (`tests/claude-code-status-ui.test.tsx`, `tests/sync-inert.test.ts`).
- **Border color CSS specificity:** `app/globals.css` defines unlayered `* { border-color }`, which overrides Tailwind `border-<color>` utilities unless styled carefully (see `Notice` in `components/settings/obsidian-section.tsx`).
- **Generated `docs/plugin-api/`:** Whenever adding or changing a server event (e.g., `cloud-changed`) or plugin contract, regenerate SDK types and docs via `node scripts/build-plugin-types.mjs <dir>` and `node scripts/build-plugin-api-reference.mjs <dir> docs/plugin-api` so staleness tests pass.
- **Crash-safe file storage:** All persistence uses synchronous atomic temp-rename writes (`src/store/atomic-write.ts`); only one server process may own a given `LH_DATA_DIR` / `LH_AUTH_FILE`.
