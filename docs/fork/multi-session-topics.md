# Multi-session topics

The topic folder holds a map of connected lessons. Each lesson has its own transcript, teaching plan and checks. This keeps a long subject in focused sittings and gives the next teacher the relevant context without another assessment.

## Starting and continuing

Choose **Multi-session** above the Teach composer on Home or New session. The teacher can also propose a topic after the initial probe. The teacher draws the broad map with `topic_plan_init`, proposes the current lesson with `plan_init` and asks for confirmation. Practice sessions stay separate.

**Continue** resumes the active unfinished lesson, including a pending question. After completion it recommends a ready direct successor, then another ready branch. The completion card shows the reason and other ready choices. A topic is complete when every required unit is complete. A teacher can preview what would become ready after the current lesson.

| Action | Effect |
| --- | --- |
| Browse with the arrows or select a map node | Preview the unit, status and missing prerequisites. No session is created. |
| Open lesson | Open the existing attempt without starting a teacher turn. If it was deleted, refresh the choice before starting over. |
| Start lesson or Start early | Resolve the unit against the latest map. A new planned unit skips probing and asks for confirmation of its own lesson plan. Early entry shows missing prerequisites. |
| Continue in a new lesson | Carry the remaining confirmed plan to the first ready step. The original lesson stays readable. |

A Start click carries a single-use in-memory token through navigation. The prompt stays out of the URL. Reloading, reopening a link or blocking tab storage cannot generate another turn. The server checks the exact initial messages, current assignment, ownership and turn state again before accepting the first submission. A late reply cannot redirect a learner who has left the page.

## What counts as progress

`deriveTopicProgress` matches each native or plugin question to its occurrence and result. A prediction provides context. A teaching check or explanation requires an answer and subsequent learner-facing feedback. An answerable question blocks splitting and completion. Dismissed, cancelled or failed checks earn no credit. A miss can be covered after feedback and still need review. The app can verify that feedback followed an answer. The teacher is responsible for its quality.

Only a successful `topic_unit_complete` result in the assigned lesson counts as a new completion. The tool can see feedback from the current turn. The result has to persist before another reader gets credit. Changing the plan recomputes coverage by step ID, so genuinely new requirements reopen the lesson. Topic revisions retain started and completed unit IDs. Diagram highlighting still uses the existing position calculation.

## Splitting a lesson

Use **This session** in the plan menu to preview the next step and remaining count. After two recorded compactions a dismissible suggestion also appears when eligible. Manual splitting works with providers that report no compactions. The lesson must be idle and locally writable, have covered material and a dependency-safe remainder, and have no open question. The menu gives a reason when blocked.

A standalone split creates a two-part topic. Further splits insert numbered continuations in the same branch and redirect downstream dependencies. If the learner made a prediction that still needs discussion, the next teacher can follow up on it. An unanswered question reopened in an earlier part stays there. The server saves and verifies the complete destination, links the map, then shortens the source last. Separate files still leave a crash window for duplicate steps or an extra chat. There is no recovery workflow.

## Who sees the handoff

- **Learner and Side Tutor** share up to three short bullets (1,200 characters). Expand **From the previous lessons** to read the recap. Ordinary assessments retain their original card. A lesson opened early refreshes from prerequisites before its first real turn. That turn fixes the recap in the conversation.
- **Teacher** receives a separate runtime instruction capped at 6,000 characters. It includes relevant goals, checked steps, unresolved misses, terminology, evidence sources and the next action. Direct prerequisites at a join share the budget. A split and the next planned unit both follow verified predecessor links, including after compaction. A later successful check with feedback clears a miss for the same step and check type. A coding pass leaves an earlier missed quiz on the review list.
- **Private content** stays out of handoffs. The app derives them locally without an extra model request. It excludes raw compaction prose, hidden answers, unrelated branches and Notes. Browser, Tutor, teacher and summarizer projections omit unverified excerpts from older synthetic seeds. Viewing them leaves stored history intact.

## Map, device layout and Notes

The strip shows the current unit number in dependency order. **Full topic** opens a list on phones and a graph on larger screens. Switch from the list to the map to see the active branch. Arrow keys move among nodes, Enter previews a selection and the action button opens or starts it. Dragging beyond 6 px (12 px with a pen) pans. Phone controls have 44 CSS pixel targets, and the suggestion hides while the software keyboard is up. Touch tablets retain the graph. Narrow Electron windows retain the desktop layout.

**This topic** filters the Notes tree and search results to live linked sessions. The first linked home can supply the default. Otherwise the app chooses a distinct local folder once a vault is available. Existing files, per-session choices and explicit clears take priority. See [Notes](notes.md#multi-session-topics) for vault changes and offline edits.

## Storage, sync and cost

The app keeps chat format 2, source organization format 1 and [Cloud Sync protocol 3](cloud-sync.md#multi-session-topics). The graph lives in `SourceFolder.topic`, links in `ChatRecord.topicLink`. Standard synthetic tool pairs and a plan marker let upstream readers display ordinary teaching sessions. A scoped `GET /api/chats/[id]/topic` returns the folder, verified lesson IDs, statuses and unavailable units. A read never rewrites the shared graph.

The server caches compact learning records by file stamp, separately from chat summaries. The cache holds at most 256 entries, 2 MiB total and 32 KiB per entry. A changed plan, local write, deletion or sync replacement invalidates stale evidence. Launch reuses the source chat, and an enabled graph extractor can process uncovered material asynchronously. See [performance](performance.md#multi-session-topics).

## Checks and limits

The `tests/topic-*.test.ts` and `.tsx` suites cover evidence, split boundaries, handoffs, tool execution, view resolution, Notes, sync, navigation and layout. Exercise a real device for Safari keyboard movement, iPad Pencil handling and the desktop app. A live teaching run is useful for judging lesson sizing, the quality of feedback and the wording of the recap.

### The owner's decisions and approved words

1. **Unified Approach A + B:** *"i find that it’s fine with 1-2 compactions, it’s just that with 4-5 the agent reasoning starts taking forever"* → *"i’ll go with a + b"* (upfront multi-session topic planning plus mid-lesson splitting at 2+ compactions or manually).
2. **Entry point:** Option 1 (*"i think option 1 is best"*) — optional `Multi-session` pill on `<Home>` and `/chat/new` Teach composers plus mid-planning upgrade when a probed subject is huge.
3. **Big connected Topic Map:** Option 1 (*"i like option 1"*) — inline Full Topic Map `PlanBlock` at planning time plus a `This session | Full topic` toggle inside the existing `PlanPopup` with clickable unit boxes.
4. **Transition & 2-compaction split triggers:** Option 1 (*"option1"*) — inline `"Continue to next session: <Unit> →"` card at unit completion, quiet dismissible banner above the composer at 2+ compactions, and anytime `"Split remaining into next session"` button in `PlanPopup`, never auto-closing the current session.
5. **Session `N+1` startup phase:** Option 1 — skip cold probing: open in `plan` confirmation for a new planned Unit (A), and resume directly in `teach` with the carried-over remaining nodes for a mid-lesson split (B).
6. **Storage, sync, main-branch compatibility & Notes Drawer:** Option 1 (*"ok, let’s do that"*) — store Topic metadata on `SourceFolder` + `ChatRecord` (keeping Cloud Sync Protocol v3 and 100% official `main`-branch session compatibility), order Topic folders `1..N` in the sidebar, and share one private `"This topic"` Obsidian Notes folder across all sessions in the topic.
7. **Phone layout:** *"i approve, make sure to not forget the phone layout when designing new toggles etc"*.
