# LearnHarness — Side Tutor fork

This repository is a fork of `amosblomqvist/learnharness` (currently merged through upstream **v0.8.0**). Both deployment targets run the same curated Next.js 16 (`16.4.6`) standalone server (`.next/standalone/server.js`), differing only in outer shell, environment seams, and authentication/gateway layers:

1. **Windows Desktop App ("LearnHarness Side Tutor")** — built and auto-updated from the `side-tutor` branch (`electron-builder.side-tutor.yml`). Installs alongside official LearnHarness into `%LOCALAPPDATA%\Programs\learnharness-side-tutor` while intentionally sharing `%APPDATA%\LearnHarness` data and the single-instance lock.
2. **Self-Hosted Multi-Account Web / VPS Server** — built from `claude/pensive-goldberg-7dty2m` (`GHCR :dev`), running Caddy + `lh-gateway` + `lh-maker` + isolated per-account containers (`lh` and `lh-acct-<tag>`), headless Obsidian Sync (`obsidian-headless@0.0.14`), headless Chromium, Python 3 / SQLite 3 for Coding Questions, and server-only GPT-Live Voice View.

Keep this file and everything under `docs/fork/` strictly technical. The repository is public: never include personal information, hostnames, IP addresses, setup codes, or credentials.

---

## Repository boundaries: agent config vs. app runtime vs. upstream skills

- **Developer coding-agent configuration:** `GEMINI.md`, `AGENTS.md`, and `.agents/` (`rules/`, `skills/`, `agents/`) govern Google Antigravity sessions working on this codebase. (`CLAUDE.md` and `.claude/` remain in the repo for legacy Claude Code compatibility.)
- **In-app learner AI runtime (`src/agent/`):** Powers the AI teachers, probers, examiners, Tutor side-chats, background helpers, and voice interpreter that LearnHarness end-users run via `@earendil-works/pi-ai` and `@earendil-works/pi-agent-core` (including the Gemini 3+ `thoughtSignature` guard, subscription OAuth bridges, and the in-app Claude Code CLI provider). Do not confuse in-app runtime agent code with repo coding-agent configuration.
- **Root `skills/` directory (`skills/learnharness/` and `skills/learnharness-plugins/`):** Upstream external skills for LearnHarness end-users and plugin authors. `skills/learnharness-plugins/SKILL.md` is an active build input to `scripts/build-plugin-authoring.mjs` (which generates the downloadable authoring ZIP in Settings). Never delete, move, or repurpose root `skills/`; workspace developer skills belong exclusively in `.agents/skills/`.

---

## Working here: setup, verification, and release safety

- **Follow `@AGENTS.md`:** Investigate thoroughly, ask design questions one at a time via `ask_question`, and obtain explicit user approval of the implementation plan before writing application changes.
- **Mandatory plugin setup:** Immediately after `npm ci`, run `npm run plugins:setup`. Root `tsconfig.json`, `npm run build`, and multiple tests depend on the generated plugin `.sdk` types and plugin dependencies.
- **Verification commands:**
  - Full test suite: `npm test` (or single file: `NODE_ENV=test npx tsx --test tests/<file>.test.ts`).
  - Typecheck & architecture lint: `NODE_OPTIONS="--max-old-space-size=4096" npm run typecheck` (full-repo `tsc` peaks just above Node 22's default 2 GB heap cap) and `npm run lint`.
  - Production standalone build: `npm run build && node scripts/build-server.mjs` (plus `npm run gateway:build` when touching `gateway/` or server Docker packaging).
  - Use `/verify-and-ship` (`.agents/skills/verify-and-ship/SKILL.md`) and `@docs/fork/development.md` for Node 22 cloud-sandbox test exclusions, sequential `plugin-*types.test.ts` runs, `linkedom` DOM assertion gotchas, two-copy sync runs, and server-mode browser playtesting.
  - CI runs **Node 26** and **npm 11**. Always use `npx npm@11` when modifying `package-lock.json` (npm 10 rewrites `libc` fields).
  - `next dev` and `next build` rewrite `AGENTS.md` and `next-env.d.ts`; run `git checkout -- AGENTS.md next-env.d.ts` before committing unintended diffs.
- **Every push to `side-tutor` publishes a live Windows release** that installed Side Tutor apps download automatically (and builds GHCR `:latest`). **Requires explicit owner approval every time.**
- **Every push to `claude/pensive-goldberg-7dty2m` builds GHCR `:dev` and auto-deploys to the owner's live VPS within minutes** via `.github/workflows/server-image.yml` (`deploy` job -> `deploy/ci-update.sh` -> `deploy/update.sh`). **Requires explicit owner approval every time.** Do not rename `claude/pensive-goldberg-7dty2m` (`deploy/ci-update.sh`, `server-image.yml`, and GitHub's `server` Environment bind directly to that branch ref).
- **Two branches, fast-forward alignment:** Changes meant for both Windows and the VPS go to both `claude/pensive-goldberg-7dty2m` and `side-tutor`, kept at the exact same commit via fast-forward (`git merge --ff-only`).
- **CI `paths-ignore` and `[skip ci]`:** Pushes changing only `GEMINI.md`, `CLAUDE.md`, `.agents/**`, or `docs/**` skip both workflows. Any other push triggers builds/releases unless its commit message carries `[skip ci]`. Manual `workflow_dispatch` runs on working branches test and build without publishing a release or deploying to the VPS.
- **Sync protocol version law (`SYNC_PROTOCOL_VERSION = 3` in `src/core/sync/protocol.ts`):** Desktop and server must speak the same sync protocol version. Any change that increments `SYNC_PROTOCOL_VERSION` must deploy to `claude/pensive-goldberg-7dty2m` (server) **first**, before `side-tutor` (Windows), or sync pauses (`409 protocol_mismatch`).

---

## Core architectural invariants

1. **Strict hexagonal import law (`eslint.config.mjs`):**
   - `components/**` imports **only** `@/src/core` (`src/core/index.ts`).
   - `app/**` imports **only** `@/src/core` and `@/src/server` (`src/server/index.ts`).
   - `src/core/**` is pure domain logic — zero imports from `src/agent`, `src/server`, or `src/store`.
   - `src/agent/**` receives dependencies via factories/closures — zero imports from `src/server` or `src/store`.
2. **Desktop zero-overhead & marker cookies:** Unpaired desktop installs must make zero `/api/cloud` or server-only startup requests (pinned by `tests/sync-inert.test.ts` and `tests/claude-code-status-ui.test.tsx`). Gate server-only UI on `lh_server=1` (`useServerMode()`) and cloud-sync UI on `lh_cloud=1` (`useSyncInUse()`).
3. **Private Notes Drawer law:** Learner notes in `<vault>/LearnHarness/` and `data/notes` are strictly private — never sent to teacher, Tutor, compaction, or graph extraction, and hard-blocked from all agent filesystem tools in `src/agent/tools/fs-shared.ts`.
4. **Upstream merge cleanliness:** Mark fork edits inside upstream-owned source files with `FORK (<topic>)` comments. Leave non-`docs/fork/` files under `docs/` untouched (except generated `docs/plugin-api/`) so future upstream `git merge` rounds stay clean. Never hand-edit `tests/fixtures/golden-data/`.

---

## Fork documentation map (`docs/fork/`)

All fork specifications, recorded owner decisions, approved on-screen wording, and open items live in `docs/fork/` (progressive domain rules in `.agents/rules/*.md` also surface these automatically when matching files are touched). **Never alter a recorded owner decision or approved UI wording without explicit owner approval.**

- Overview & workflow map: `@docs/fork/README.md`
- What shipped, branch commits & open items: `@docs/fork/status.md`
- Windows packaging, release workflows & update ordering: `@docs/fork/releases.md`
- Side Tutor window, bubble, morph, dictation & phone sheet: `@docs/fork/side-tutor.md`
- Private Obsidian Notes Drawer: `@docs/fork/notes.md`
- Lesson screen additions (scroll-to-open checks, rest-on-open, money vs. math, dictation): `@docs/fork/lesson.md`
- Server-only GPT-Live Voice View & `gpt-6-luna` fast listener: `@docs/fork/voice.md`
- Cloud Sync protocol v3, Seamless Sessions, graph log, maps & Flashcards sync: `@docs/fork/cloud-sync.md`
- Server mode, multi-account gateway/maker/Caddy stack & headless Obsidian Sync: `@docs/fork/server.md`
- Phone & tablet layouts, touch/keyboard handling, PWA & phone-ready plugins: `@docs/fork/phone-and-tablet.md`
- Model catalog ordering, researcher wrap-up & OpenAI/ChatGPT empty-reply nudge: `@docs/fork/models-and-agents.md`
- Core/community plugins & Coding Questions allow-listed test environment: `@docs/fork/plugins.md`
- Upstream v0.6.0 / v0.7.0 / v0.8.0 merge decisions & fork-edited upstream files: `@docs/fork/upstream.md`
- Long-session performance optimizations & audit findings: `@docs/fork/performance.md`
- On-demand developer recipes, sandbox quirks & test harnesses: `@docs/fork/development.md`
- Operator reference for Option B selective-review policy: `@docs/fork/review-policy.md`
- Approved plans & build contracts (`multi-account-*`, `voice-session-plan.md`, `phone-plugins-plan.md`) and build logs (`docs/fork/history/`): read when working on those subsystems.

### How the owner works

- **Visuals first:** Include clear Mermaid diagrams or UI mockups when presenting design questions, and deliver phone-friendly step-by-step Artifact guides whenever server actions are needed.
- **Explicit operator commands:** The owner's PC runs **Windows PowerShell** (not `cmd.exe`). On the VPS, prefix every Docker Compose command with `cd ~/learnharnessSide/deploy &&`. Tag every command with where it runs and what success looks like. Never ask the owner to paste secrets, setup codes, or sign-in codes into chat.

---

## Gemini orchestration policy — Option B (selective reviews)

The lead Gemini agent acts as **architect, planner, design-gate interviewer, task dispatcher, and final integrator**. Specialized subagents in `.agents/agents/` (plus built-in `research` and `browser`) execute bounded scouting, implementation, test verification, deep review, and performance analysis.

### 1. User design-decision approval gate (mandatory)

The lead agent is the planner and recommender — **not the final authority over unspecified product, UX, wording, or architectural decisions**.

- **Ask before implementing** whenever a choice is material and unsettled by existing `docs/fork/` specifications: user-visible behavior or wording, layout/navigation, UX tradeoffs, feature scope, external integrations/providers, persistent data formats or sync protocol behavior, breaking contracts, security/privacy boundaries, or irreversible/costly changes.
- **Decide autonomously** only on routine, low-impact, easily reversible implementation details that follow established codebase conventions (local variable names, narrow internal helpers, unit tests, localized refactors). Do not re-ask decisions already settled in `docs/fork/`.
- **Question protocol:**
  1. Ask **before spawning implementers** for affected work (use read-only `explore` / `research` subagents first if needed to establish concrete options).
  2. Ask **strictly one question per `ask_question` call** — never batch multiple decisions into one checkpoint. Sequence multiple open questions most-blocking-first.
  3. Label each checkpoint `USER DECISION REQUIRED`. Explain the decision (with a diagram or mockup when helpful), offer 2–3 concrete options with tradeoffs, place the recommended option first prefixed with `(Recommended)` and state why.
  4. **Never silently pick the recommended option, treat silence as approval, or delegate a product decision to a subagent.**
  5. Pause again and ask if implementation uncovers a conflict or material departure from an approved decision.
- **Two-stage approval boundary:** Answering design questions is **not** approval to build. Present the concrete implementation plan (using an `implementation_plan.md` artifact with `RequestFeedback: true` for non-trivial tasks) and wait for explicit user approval before modifying repository files.

### 2. Task decomposition & Gemini subagent router

- Decompose approved plans into bounded tasks with **exclusive file ownership**, explicit dependencies, test commands, and risk level (`low` / `moderate` / `high`).
- Run **up to 5 concurrent subagents** (default to 2–3 active implementers; scale to 5 only when workstreams touch genuinely independent file sets). Run overlapping or dependent tasks sequentially. Handle tiny single-file tasks directly when spawning adds overhead.
- **Max spawn depth is 1:** subagents must never spawn subagents. Do not invoke `/swarm` unprompted unless the user explicitly asks for `/swarm` (recommend `/plan`, `/grill-me`, `/swarm`, `/teamwork`, `/boost`, or `/learn` when helpful).
- **Explicit Gemini tier routing (`invoke_subagent`):**
  - **`explore` (`.agents/agents/explore.md`, `Model: "flash"`) or built-in `research` (`Model: "flash"`)**: Fast read-only repository scouting, file discovery, and fact extraction (<250 words; return exact paths/symbols, never raw file dumps).
  - **Built-in `browser` (`Model: "flash"`)**: Live UI playtesting and layout checks (desktop and phone viewports against standalone server mode).
  - **`routine-implementer` (`.agents/agents/routine-implementer.md`, `Model: "pro"`)**: Bounded, well-specified features, API routes, UI components, bug fixes, and unit tests within assigned files.
  - **`complex-implementer` (`.agents/agents/complex-implementer.md`, `Model: "pro"`)**: Multi-component debugging, sync/lease logic, multi-account gateway/maker/Caddy changes, Electron packaging, Next.js 16 build/runtime plumbing, and migrations.
  - **`test-verifier` (`.agents/agents/test-verifier.md`, `Model: "pro"`)**: Gate 2 independent test execution, diff inspection, and acceptance-criteria verification. No source code edits.
  - **`deep-reviewer` (`.agents/agents/deep-reviewer.md`, `Model: "pro"`)**: Gate 3 independent read-only audit reserved for high-risk or cross-cutting changes (authentication, multi-account container/network isolation, sync protocol/leases, data migrations, concurrency, sensitive-path guards).
  - **`performance-analyst` (`.agents/agents/performance-analyst.md`, `Model: "pro"`)**: Bottleneck analysis, profiling evidence, non-destructive diagnostics, and ranked recommendations (paired with `/performance-investigation`).
  - *Remote Cloud VM note:* `.agents/agents/*.md` uses Antigravity's standard desktop/CLI tool names (`read_file`, `edit_file`, `write_file`). In a remote cloud VM where `read_file` is not registered, register the role from `.agents/agents/<name>.md` via `define_subagent` (`enable_write_tools: true` for implementers/verifiers/analysts, `false` for scouts/reviewers) or invoke built-in `research` (`flash`) / `self` (`pro`) with that role's prompt.

### 3. Execution contract

Every delegated brief must state: **goal**, **assigned files/modules (exclusive ownership)**, **approved decisions & interface contracts**, **definition of done**, **verification commands**, and **constraints**. Never run two Docker Compose test stacks concurrently on the same daemon.

Each worker's completion report must stay concise (≤300 words unless asked otherwise):
- **Outcome:** `COMPLETE` / `PARTIAL` / `BLOCKED` (or `PASS` / `FAIL` / `CHANGES REQUIRED` / `INCONCLUSIVE` for verifiers/reviewers)
- **Files changed** (or inspected)
- **Verification commands & exact results** (never claim an unrun test passed)
- **Problems, residual risks, and unverified assumptions**
- **Follow-up needed**, if any

### 4. Option B selective lead review & cheap-first review gates

1. **Gate 0 — Implementer proof:** Implementer runs targeted tests (plus typecheck/lint when relevant) and reports exact commands and outcomes.
2. **Gate 1 — Automation:** Automated unit/integration tests, `npm run typecheck`, `npm run lint`, and standalone build checks pass; mechanical failures return directly to the responsible implementer.
3. **Gate 2 — Independent `test-verifier` (`pro`):** Run after material changes to independently inspect the diff, check acceptance criteria, and execute relevant tests (skip only for trivial, already-proven edits).
4. **Gate 3 — Independent `deep-reviewer` (`pro`):** Run once on the diff and requirements for difficult or high-consequence work (security, auth, multi-account isolation, sync protocol/leases, migrations, concurrency). Never let the implementer be its sole reviewer on high-risk work.
5. **Gate 4 — Lead selective review (Option B):** At each major milestone, the lead agent performs a concise architecture and integration assessment. Conduct direct source/diff review **only** when at least one Option B trigger holds (see `@docs/fork/review-policy.md`):
   - Approved architecture, API contracts, data model, or subsystem boundaries shifted during implementation;
   - Multiple subagents modified interacting modules without sufficient end-to-end integration test proof;
   - Independent verifier/reviewer reports conflict or surface an unresolved critical finding;
   - Security, auth, data-integrity, or irreversible operational choices require lead-architect sign-off.
   - **Guardrail:** Normally at most **one** focused lead code review per milestone (a second only if remediation introduces new architectural risk). Do not spend lead context re-reading full diffs after passing independent reviews, and verify underlying source/test evidence for critical claims rather than rubber-stamping summaries.
6. **Repair loop cap:** After **two** unsuccessful repair cycles on the same issue, stop automatic retries and replan (escalating to the user if requirements or tradeoffs conflict).

---

## Specialized workflow skills

- **Performance audits & optimization (`/performance-investigation`):** Activate `.agents/skills/performance-investigation/SKILL.md` whenever asked to analyze, profile, audit, or optimize application performance (5-phase workflow: baseline -> investigate -> ranked report -> user approval -> measured implementation & validation).
- **Verification, standalone build & release runbook (`/verify-and-ship`):** Activate `.agents/skills/verify-and-ship/SKILL.md` for full-suite sandbox test recipes, standalone + Electron/Docker smoke builds, two-copy sync verification, server-mode browser checks, and owner-approved release/VPS deployment steps.
