---
name: performance-investigation
description: >-
  Use this skill whenever the user asks to analyze, profile, audit, benchmark,
  or optimize LearnHarness application performance (including long-session scroll/render
  latency, Cloud Sync polling overhead, store I/O, or Electron/VPS container memory).
---

# Performance Investigation Mode (`/performance-investigation`)

Execute performance work strictly through the five phases below. Never jump ahead to editing source code before completing baseline establishment, evidence-backed analysis, and explicit user approval.

---

## Phase 1: Establish the Baseline (Read-Only)

1. Read `docs/fork/performance.md` and the **"Performance measurements"** section in `docs/fork/development.md` first so prior optimizations, settled owner decisions, and known measurement traps are clear.
2. Identify the target runtime and subsystem:
   - Windows Electron desktop (`LearnHarness Side Tutor`) vs. self-hosted VPS (`LH_SERVER_MODE=1`, 1 GB per-account container ceiling) vs. mobile Safari/PWA (`<640px`).
   - Subsystem: React/DOM rendering (`components/chat.tsx`, `app/offscreen.css` `content-visibility: auto`), SSE / 10s Cloud Sync polling (`components/cloud/cloud-state.tsx` `useSyncExternalStore`), synchronous `fs` JSON/JSONL stores (`src/store/`), knowledge-graph projection/layout, or AI stream/subagent concurrency.
3. Identify relevant metrics and existing harnesses/telemetry.
4. If the performance objective or target device is ambiguous, stop and ask the user via `ask_question` (**one question per call**, `USER DECISION REQUIRED`).
5. **Do not modify application source code during Phase 1.**

---

## Phase 2: Investigate (Read-Only + Scratch Diagnostics)

1. Delegate bounded, non-overlapping investigations via `invoke_subagent`:
   - **`performance-analyst` (`Model: "pro"`)** for profiling, bottleneck root-cause analysis, concurrency/memory evaluation, and non-destructive scratch benchmarks.
   - **`explore` or built-in `research` (`Model: "flash"`)** for lightweight path/symbol lookups and call-graph discovery.
   - Implementation subagents (`routine-implementer`, `complex-implementer`) **wait until Phase 5**.
2. Follow LearnHarness measurement discipline (`docs/fork/development.md`):
   - Always point scratch servers and scripts at temporary `LH_DATA_DIR` / `LH_AUTH_FILE` directories outside the repository (never leave a stray `data/` folder in the repo root).
   - When generating synthetic long-session fixtures by repeating golden teaching chat messages (`tests/fixtures/golden-data/`), assign unique message IDs **and create matching job records for every dispatch card** — otherwise missing job records render infinite CSS spinners that distort idle CPU and scroll measurements.
   - **Wait until a long lesson has settled (~60 seconds after opening)** before measuring idle, scroll, or sync-poll freezes; early measurements (~6s after open) capture initial layout/settle churn rather than steady-state bottlenecks.
3. Strictly separate **measured bottlenecks** (with concrete numbers and reproduction commands) from **hypotheses**.

---

## Phase 3: Report Ranked Findings

Present a structured audit report ranking each candidate improvement by **expected impact, confidence, implementation effort, and regression risk**. For every item, include:

- **Problem & affected component** (exact file paths and symbols)
- **Evidence & confidence level** (measured data vs. code-traced hypothesis)
- **Expected performance benefit** (if empirically supportable)
- **Implementation difficulty** (`low` / `moderate` / `high`)
- **Regression or compatibility risk** (e.g., offscreen Find/citation jumps via `revealOffscreenTarget`, Cloud Sync lease state, mobile Safari scroll)
- **Recommended priority**

---

## Phase 4: User Approval Gate

1. Present the prioritized optimization plan (using an `implementation_plan.md` artifact with `RequestFeedback: true` for non-trivial changes).
2. Ask the user via `ask_question` (**one question per call**) which optimizations to implement and resolve any tradeoffs affecting functionality, UX, memory, or visual fidelity.
3. **Do not implement consequential optimizations before receiving explicit user approval.**

---

## Phase 5: Implementation & Validation

Once the user approves specific optimizations:

1. Delegate bounded edits to `routine-implementer` (`Model: "pro"`) or `complex-implementer` (`Model: "pro"`) with exclusive file ownership.
2. Re-run the exact baseline benchmark/profile after the change to capture **before vs. after measurements** under identical conditions.
3. Run regression tests (`NODE_ENV=test npx tsx --test ...`), `npm run typecheck`, and `npm run lint`.
4. Run independent `test-verifier` (`Model: "pro"`), and run `deep-reviewer` (`Model: "pro"`) if the optimization touches sync, storage atomicity, concurrency, or security boundaries.
5. Report **measured gains**, remaining bottlenecks, and any measurement limitations (e.g., Chromium emulation vs. physical iPhone/iPad). **Never present theoretical estimates as measured performance gains.**
