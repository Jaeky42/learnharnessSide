---
name: verify-and-ship
description: >-
  Use this skill when running full or targeted verification suites, building the
  curated Next.js standalone server or multi-account gateway, playtesting server
  mode or two-copy Cloud Sync in a browser, or preparing an owner-approved ship
  to claude/pensive-goldberg-7dty2m and side-tutor.
---

# Verification, Standalone Build & Release Runbook (`/verify-and-ship`)

Consult `docs/fork/development.md`, `docs/fork/releases.md`, and `docs/fork/status.md` alongside this runbook.

---

## 1. Dependencies & Mandatory Plugin Setup

1. CI and `Dockerfile` run **Node 26** and **npm 11**. Whenever modifying `package-lock.json`, always use `npx npm@11 install ...` (npm 10 corrupts `libc` entries).
2. Immediately after `npm ci`, run:
   ```bash
   npm run plugins:setup
   ```
   Without `plugins:setup`, root `npm run typecheck`, `npm run build`, and plugin tests fail because `plugins/*/.sdk` types and plugin `node_modules` are missing.

---

## 2. Typecheck, Lint & Test Execution

1. **Typecheck & architectural import law:**
   ```bash
   NODE_OPTIONS="--max-old-space-size=4096" npm run typecheck
   npm run lint
   ```
   *(Note: across 580+ test files, 5 plugins, gateway, and app code, `tsc --noEmit` peaks slightly above Node 22's default 2 GB V8 heap limit.)*
2. **Plugin SDK type tests (run serially first to avoid 30s `tsc` timeouts):**
   ```bash
   NODE_ENV=test npx tsx --test --test-concurrency=1 tests/plugin-*types.test.ts
   ```
3. **Targeted & full unit/UI tests:**
   - Single file: `NODE_ENV=test npx tsx --test tests/<file>.test.ts`
   - Plugin suites (not matched by `tests/*.test.{ts,tsx}`):
     ```bash
     NODE_ENV=test npx tsx --test plugins/coding-questions/tests/test-environment.test.ts plugins/coding-questions/tests/runner.test.ts
     node --test plugins/flashcards/tests/store.test.cjs plugins/flashcards/tests/backend.test.cjs
     python3 -B -m unittest discover -s tests/skills -v
     ```
   - **Cloud sandbox / Node 22 caveats (`docs/fork/development.md`):**
     - Run test files sequentially or in small batches under shared memory limits so workers are not OOM-killed.
     - On Node 22 / no-IPv6 sandboxes, **omit `tests/safe-fetch.test.ts`** (hangs) and expect the 4 documented baseline environment failures (`tests/safe-fetch-connector.test.ts`, `tests/passive-tooltip.test.tsx`, 1 case in `tests/plugin-document-proxy.test.ts`, and 1 Node-22 case in `tests/subscription-auth.test.ts`). All pass on Node 26 CI.
     - Never pass two unequal `linkedom` DOM nodes to `assert.equal` (causes a ~1.4 GB RAM / 100% CPU diff hang — assert on IDs or text instead).
     - Gateway tests using `tests/helpers/gateway-fakes.ts` (`T0 = 2026-11-15`) must pass `now: () => h.clock.now` into `startGateway`.
     - Obsidian E2E cases in `tests/obsidian-sync.test.ts` require installing `obsidian-headless@0.0.14` into a scratch prefix (`npm install -g --prefix /tmp/lh-ob --allow-scripts=better-sqlite3 obsidian-headless@0.0.14`) and exporting `LH_TEST_OB_CLI=/tmp/lh-ob/lib/node_modules/obsidian-headless/cli.js`.

---

## 3. Production Standalone Build & Clean Tree Checks

1. Build the Next.js standalone app, curate the standalone payload (required so core plugins load!), and bundle the multi-account gateway/maker:
   ```bash
   npm run build
   node scripts/build-server.mjs
   npm run gateway:build
   ```
2. **Troubleshooting `build-server.mjs`:** If tests ran without `LH_DATA_DIR`, a stray repo-root `data/` folder may get traced into `.next/standalone/data`, causing `build-server.mjs` to refuse packaging. Remove `data/` and `.next/standalone/data` and re-run `npm run build && node scripts/build-server.mjs`.
3. **Clean Next.js auto-rewrites before committing:**
   ```bash
   git checkout -- AGENTS.md next-env.d.ts
   ```
   (Unless an intentional update to `AGENTS.md` or `next-env.d.ts` is part of the approved task.)

---

## 4. Browser Verification (Server Mode & Phone Viewport)

1. Copy `tests/fixtures/golden-data` into a scratch `LH_DATA_DIR` (e.g., `/tmp/lh-verify/data`) — never point a test server at the repo root.
2. Start the curated standalone server in server mode as a background daemon (`IsDaemon: true` in `run_command`):
   ```bash
   NODE_ENV=production LH_SERVER_MODE=1 LH_DATA_DIR=/tmp/lh-verify/data LH_AUTH_FILE=/tmp/lh-verify/secrets/auth.json PORT=3100 node .next/standalone/server.js
   ```
3. Read the one-time setup code from the server log (never paste real production setup codes into chat), then delegate UI verification to the built-in `browser` subagent (`Model: "flash"`) at `http://localhost:3100` across both desktop width and mobile phone width (`390x664` CSS px for iPhone 13 Safari viewport).
4. For two-copy Cloud Sync verification, follow the **"Two copies for a sync run"** recipe in `docs/fork/development.md` (running two `.next/standalone/server.js` instances on separate ports and scratch folders, stopping desktop copies with `kill -9` when simulating abrupt offline disconnects).

---

## 5. Pre-Ship & Owner-Approved Release Checklist

1. **Dry runs (`workflow_dispatch`):** When validating packaging or Docker changes on a working branch before shipping, trigger `side-tutor-windows.yml` and/or `server-image.yml` via `workflow_dispatch` (runs every test, installer build, smoke check, and 111-case multi-account crossing suite without publishing a release or deploying to the VPS).
2. **Explicit owner approval (MANDATORY):** Never push to `claude/pensive-goldberg-7dty2m` or `side-tutor` without the owner's explicit sign-off for that push.
3. **Branch ordering & fast-forward law:**
   - Both release branches move **only by fast-forward** (`git merge --ff-only`).
   - If `SYNC_PROTOCOL_VERSION` increased (currently `3`), push `claude/pensive-goldberg-7dty2m` (server `:dev`, auto-deploys to the owner's VPS) **first**, confirm the VPS update succeeds, and only then push the exact same commit to `side-tutor` (Windows auto-update release + `:latest`).
   - For docs-only / agent-config-only commits that happen to touch non-ignored files (such as `.github/workflows/*.yml`), include `[skip ci]` in the commit message when no build/release should trigger.
4. **Ship documentation & owner handoff:**
   - Record ships in `docs/fork/status.md` (one row) and `docs/fork/history/ship-log.md` (branch, commits, release, rollback path, owner's approval words).
   - Provide a concise **"What to try on your server / devices"** checklist (and a phone-friendly Artifact guide with `cd ~/learnharnessSide/deploy &&` prefixes on VPS commands and PowerShell syntax on Windows whenever manual operator commands are required).
