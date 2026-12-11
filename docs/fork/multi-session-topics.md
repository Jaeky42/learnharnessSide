# Multi-session topics: big connected topic maps, unit handoffs, and mid-lesson splits

Large subjects can span multiple focused teaching sessions under one shared **Topic folder** instead of accumulating 4–5 compactions inside a single heavy session.

## How it works now

### 1. Two ways a Multi-Session Topic starts (Unified Approach A + B)

- **Upfront Multi-Session Topic (Approach A):**
  - On the home screen (`components/home.tsx`) and `/chat/new` (`components/new-session.tsx`), a **`Multi-session`** toggle pill sits above the Teach composer (`components/composer-actions.tsx`).
  - During a regular teaching session's initial planning turn (right after `probe_done`), the teacher can also upgrade a broad subject into a Multi-Session Topic when the material exceeds a single focused sitting.
  - The teacher calls `topic_plan_init` (`src/agent/tools/topic.ts`) once to author a **Master Topic Map** — a Mermaid `graph TD` dependency DAG of session-sized units — alongside `plan_init` for Unit 1's focused session plan, then asks the learner to confirm.
- **Organic Mid-Lesson Split (Approach B):**
  - When any teaching session reaches **2 or more compactions** (`compactionCountOf(messages) >= 2`) with `upcoming` plan nodes still left, a quiet dismissible banner appears above the composer offering **`Split remaining plan into next session →`**.
  - Inside `PlanPopup` (`components/plan-block.tsx`) on the **`This session`** view, **`Split remaining into next session`** is also available manually whenever carvable remaining plan nodes exist — including on older heavy sessions created before Multi-Session Topics existed.
  - Splitting a standalone session upgrades it into a 2-unit Topic folder (`Part 1` → `Part 2`); splitting a session already inside a Topic inserts `<unit>-part-<k>` into the Topic DAG and rewires downstream prerequisite edges (`insertSplitContinuationUnit` in `src/core/topic.ts`).

### 2. The two-level DAG map (`This session | Full topic`)

- `PlanPopup` (`components/plan-block.tsx`) reuses `PlanDiagram`, Dagre layout, wheel/button zoom, and mobile two-finger pinch-zoom (`usePinchZoom`) for both levels:
  - **`This session`:** the current unit's 5–15 reasoning-step `PlanTree`.
  - **`Full topic`:** the Master Topic Map connecting all units across the topic as a dependency DAG (`visited` for completed units, yellow glow `current` for the active unit, `upcoming` for unstarted units).
- Tapping a unit box on **`Full topic`** jumps straight to that unit's session when it already exists, or launches that unit's session via `POST /api/chats/[id]/topic-advance` (`mode: "unit"`). Dragging past the tap slop (`6 px` mouse/finger, `12 px` stylus/Apple Pencil) pans without misfiring a unit click.
- Inside a Topic session, a compact strip beneath `TopBar` shows `<Topic> · Unit k of N` with **`← Prev`** and **`Next →`** navigation.

### 3. Session `N` → Session `N+1` continuity, Side Tutor, Notes Drawer, and Cloud Sync v3

- **Unextracted tail flush:** Advancing or splitting fires `flushTailExtraction` (`src/server/topic-service.ts`) asynchronously whenever `uncoveredTokens > 0` (even below the standard `4,096`-token periodic threshold) so Session `N`'s closing definitions merge into the global Knowledge Graph without blocking navigation.
- **Pedagogical Handoff Brief:** `buildPedagogicalHandoffBrief` (`src/core/topic.ts`) compiles a bounded brief (~2.5k tokens max) from completed unit landmarks, the latest compaction summary, recent post-cut teacher definitions/notation, and graded check outcomes (`questionCallsOf` strengths vs. misses / `"I don't know"`).
- **Skipping cold `probe`:**
  - **New planned unit (`mode: "unit"`):** Seeds a completed `probe_done` carrying the Handoff Brief (`buildTopicSeedMessages`), skipping cold probing and opening directly in **`plan`** confirmation for the new unit.
  - **Mid-lesson split (`mode: "split"`):** Trims Session `N`'s `tree` to its covered nodes (`keptTree`), seeds Session `N+1` with `probe_done` **plus** `plan_init` + `plan-block` for `remainingTree`, and instructs the teacher to resume directly in **`teach`** on the first remaining node without re-asking to confirm the already-approved plan.
- **Side Tutor continuity:** `sideChatLessonDocument` (`src/core/side-chat.ts`) prepends `### Earlier sessions in this topic` from `record.topicLink.handoffBrief` — retained even after Session `N+1` itself compacts — while keeping compaction answer keys and private Obsidian Notes out.
- **Ordered sidebar & shared `"This topic"` Notes Drawer:**
  - Topic folder sessions sort in `1..N` topological unit order (`src/core/session-folders.ts`).
  - All sessions in a Topic share one Obsidian Notes `homeFolder` (`<vault>/LearnHarness/<Topic>/`) and widen the Notes Drawer scope button from `"This session"` to **`"This topic"`** (`components/notes/notes-drawer.tsx`). Notes in `<vault>/LearnHarness/` and `data/notes` remain strictly private and hard-blocked from all AI tools (`src/agent/tools/fs-shared.ts`).
- **Cloud Sync Protocol v3 & official `main` compatibility:**
  - Topic DAG metadata lives on `SourceFolder.topic` (`f|<folderId>` map items) and per-session links live on `ChatRecord.topicLink` (`CURRENT_CHAT_VERSION = 2`, `SourceOrganization.version = 1`, `SYNC_PROTOCOL_VERSION = 3`).
  - Seeded messages use strictly upstream-valid `LhMessage` shapes (zero custom non-upstream `customType` markers), so opening `%APPDATA%\LearnHarness` in official `main` LearnHarness renders every Multi-Session Topic cleanly as a normal folder of teaching sessions.
- **Phone layout (`< 640 px`, browser only, `app/phone.css`):**
  - `TopBar` adds zero extra chips (`Plan` remains icon-only and opens the two-level `PlanPopup`).
  - `PlanPopup` hides desktop-only status/scroll hints, enlarges the `This session | Full topic` tabs and `Split remaining` / zoom buttons to finger targets, and hides the 2-compaction split banner whenever the soft keyboard is up (`body[data-lh-keyboard-up] [data-phone="split-banner"]`).

### The owner's decisions and approved words

1. **Unified Approach A + B:** *"i find that it’s fine with 1-2 compactions, it’s just that with 4-5 the agent reasoning starts taking forever"* → *"i’ll go with a + b"* (upfront multi-session topic planning plus mid-lesson splitting at 2+ compactions or manually).
2. **Entry point:** Option 1 (*"i think option 1 is best"*) — optional `Multi-session` pill on `<Home>` and `/chat/new` Teach composers plus mid-planning upgrade when a probed subject is huge.
3. **Big connected Topic Map:** Option 1 (*"i like option 1"*) — inline Full Topic Map `PlanBlock` at planning time plus a `This session | Full topic` toggle inside the existing `PlanPopup` with clickable unit boxes.
4. **Transition & 2-compaction split triggers:** Option 1 (*"option1"*) — inline `"Continue to next session: <Unit> →"` card at unit completion, quiet dismissible banner above the composer at 2+ compactions, and anytime `"Split remaining into next session"` button in `PlanPopup`, never auto-closing the current session.
5. **Session `N+1` startup phase:** Option 1 — skip cold probing: open in `plan` confirmation for a new planned Unit (A), and resume directly in `teach` with the carried-over remaining nodes for a mid-lesson split (B).
6. **Storage, sync, main-branch compatibility & Notes Drawer:** Option 1 (*"ok, let’s do that"*) — store Topic metadata on `SourceFolder` + `ChatRecord` (keeping Cloud Sync Protocol v3 and 100% official `main`-branch session compatibility), order Topic folders `1..N` in the sidebar, and share one private `"This topic"` Obsidian Notes folder across all sessions in the topic.
7. **Phone layout:** *"i approve, make sure to not forget the phone layout when designing new toggles etc"*.

### Rulings, limits and open items

- **Rulings made while building, for the owner to review:**
  - Handoff brief character cap (`10,000` characters, ~2,500 tokens) in `buildPedagogicalHandoffBrief` so Session `N+1` opens immediately (`< 100 ms`) with zero extra blocking LLM summarization call at click time.
  - Tap-vs-pan pointer slop in `PlanPopup` (`6 px` for mouse/touch, `12 px` for `pointerType === "pen"` matching iPad Apple Pencil slop) before `setPointerCapture`.
  - Auto-hiding `[data-phone="split-banner"]` while `body[data-lh-keyboard-up]` is active on a phone so typing keeps maximum vertical room.
- **What only the owner's devices or a real model run can confirm:**
  - How naturally the live teaching model sizes upfront Topic units vs. per-session `plan_init` trees across different subjects, and the feel of tapping unit boxes inside `PlanPopup` on a physical iPhone and iPad with Apple Pencil.

### Code and tests

- Core contracts & pure engine: `src/core/contracts/topic.ts`, `src/core/topic.ts`, `src/core/source-organization.ts`, `src/core/session-folders.ts`, `src/core/side-chat.ts`, `src/core/sync/maps.ts`.
- Store & sync guard: `src/store/chats.ts`, `src/server/sync/guarded-stores.ts`.
- Agent tools & prompt: `src/agent/tools/topic.ts`, `src/agent/tools.ts`, `src/agent/teacher-agent.ts`, `src/agent/prompts/teacher/10-planning.md`.
- Server coordinator & routes: `src/server/topic-service.ts`, `src/server/chat-handler.ts`, `src/server/side-chat.ts`, `app/api/chats/route.ts`, `app/api/chats/[id]/topic-advance/route.ts`.
- UI & phone styles: `components/composer-actions.tsx`, `components/home.tsx`, `components/new-session.tsx`, `components/start-session.ts`, `components/plan-block.tsx`, `components/chat.tsx`, `components/notes/notes-drawer.tsx`, `components/sidebar-folders.tsx`, `components/sidebar.tsx`, `app/phone.css`.
- Tests: `tests/topic-core.test.ts`, `tests/topic-sync-and-compat.test.ts`, `tests/topic-advance-and-tools.test.ts`, `tests/topic-ui.test.tsx`.
