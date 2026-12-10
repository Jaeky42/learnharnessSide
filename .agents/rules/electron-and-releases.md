---
trigger: glob
description: "Windows Electron Side Tutor packaging, standalone curation, smoke scripts, and GitHub Actions release/server workflow rules."
globs: "electron/**, electron-builder*.yml, .github/workflows/**, scripts/build-server.mjs, scripts/smoke-*.mjs"
---

# Electron Desktop Packaging & Release Workflow Rules

Before changing any file in `electron/`, `electron-builder*.yml`, `.github/workflows/`, or `scripts/build-server.mjs`, read `@docs/fork/releases.md` and `@docs/fork/status.md`.

## 1. Windows "LearnHarness Side Tutor" Coexistence Invariants

- **Separate install folder, shared data folder:**
  - `electron-builder.side-tutor.yml` sets `appId: com.learnharness.SideTutor`, `productName: LearnHarness Side Tutor`, `win.executableName: LearnHarnessSideTutor`, and `extraMetadata.name: learnharness-side-tutor` so one-click NSIS installs to `%LOCALAPPDATA%\Programs\learnharness-side-tutor` without overwriting official LearnHarness (`tests/side-tutor-install.test.ts`).
  - `electron/main.cjs` pins `app.setName("LearnHarness")`, so Side Tutor intentionally shares `%APPDATA%\LearnHarness` (`data/`, `auth.json`) and the Electron single-instance lock with the official app. `nsis.deleteAppDataOnUninstall` must remain `false`.
- **`publish` must stay a single YAML object (never an array):** `electron-builder` concatenates arrays across `extends`; a list in `electron-builder.side-tutor.yml` would retain upstream's update feed ahead of `Jaeky42/learnharnessSide`.
- **`app.asar` minimal allowlist (`electron-builder.yml`):** `"!**/*"` comes first so `app.asar` packs only `electron/**/*`, `package.json`, `electron-updater` (+ its runtime dependency closure), and `jose`. The Next.js standalone server ships unpacked via `extraResources` (`Resources/server/standalone/`).
- **Fork edits in `electron/`:** Preserve `FORK (startup announcements off)` in `electron/main.cjs` (pinned by `tests/startup-messages-off.test.ts`), `isObsidianOpenLink` (`obsidian://open` allow-list), and `pendingCallbackOrigin` in `electron/chatgpt.cjs`.

## 2. Standalone Server Curation (`scripts/build-server.mjs`)

- Always run `node scripts/build-server.mjs` after `npm run build` before smoke testing or running `.next/standalone/server.js` (otherwise core plugins fail to load).
- `build-server.mjs` aborts if `.next/standalone/data`, `auth.json`, `*-credentials.json`, or `.env*` exist (remove any stray repo-root `data/` created by tests run without `LH_DATA_DIR`), and verifies external `.next/node_modules/*` symlinks resolve to top-level `standalone/node_modules` for Windows NSIS compatibility.

## 3. Workflow & Branch Safety

- Only two workflows exist (`side-tutor-windows.yml` and `server-image.yml`); upstream's workflows remain deleted (`docs/fork/upstream.md`).
- Keep `package.json` `"version"` at upstream's base (`0.8.0`) in git; `side-tutor-windows.yml` stamps `<major>.<minor>.<GITHUB_RUN_NUMBER>` ephemerally on the runner.
- Run workflow contract tests (`tests/deploy-files.test.ts`, `tests/server-image-languages.test.ts`, `tests/plugin-setup.test.ts`, `tests/server-image-browser.test.ts`) after any `.github/workflows/` edit.
- Never push to `side-tutor` or `claude/pensive-goldberg-7dty2m` without explicit owner approval.
