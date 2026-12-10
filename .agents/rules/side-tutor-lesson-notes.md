---
trigger: glob
description: "Side Tutor overlay/bubble/sheet, private Obsidian Notes Drawer privacy & editor behavior, and lesson screen fork additions."
globs: "components/side-tutor*, src/core/tutor-view.ts, components/notes/**, src/core/notes.ts, src/server/notes.ts, src/store/notes.ts, app/api/notes/**, components/chat.tsx, components/check-blank-space.ts, components/rest-on-open.ts, src/core/content-reader.ts, src/core/math-delims.ts, src/agent/tools/fs-shared.ts"
---

# Side Tutor, Notes Drawer & Lesson Screen Rules

Before modifying these areas, read the matching specification:
- Side Tutor: `@docs/fork/side-tutor.md`
- Notes Drawer: `@docs/fork/notes.md`
- Lesson screen additions: `@docs/fork/lesson.md`

## 1. Side Tutor (`components/side-tutor*.tsx`, `src/core/tutor-view.ts`)

- **Shared upstream engine, fork UI:** Runs on upstream's `useSideThread` / `chat.sideChats` engine (persisted in `ChatRecord`, visible to the main teacher on subsequent turns, billed to session stats, synced across devices) in **both teaching and practice sessions**, while suppressing upstream's inline side card, `?` gutter markers, and `Ctrl+J`.
- **Window & phone UX invariants:**
  - Always starts minimized as a round icon-only bubble on session open (`16px` from right edge, `20px` above dock).
  - Morphs cleanly (`260ms` open / `210ms` close, `prefers-reduced-motion` aware) into a translucent blurred floating window (`localStorage["lh:side-tutor:pos"]` & `size`, `left`/`right`/`bottom`/corner resize handles — never top) ranked above plugin surfaces such as Drawing Pad (`useSurfaceChromeStyle`).
  - Displays all step threads in a single unified scroll separated by 1-line plain-text step dividers (`orderTutorThreads`, `tutorStepLabel`), and shares Deepgram dictation via `SIDE_TUTOR_DICTATION_ID`.
  - Under `640px` (`!inElectron()`), renders as a 75%-height bottom sheet with swipe-down-to-minimize (`components/phone/tutor-sheet-swipe.ts`).

## 2. Notes Drawer (`components/notes/`, `src/*/{notes,obsidian-sync}.ts`)

- **Absolute privacy law:** Learner Markdown notes in `<vault>/LearnHarness/` and bookkeeping under `data/notes` are **strictly private** — never sent to the teacher, Tutor, compaction, or knowledge-graph extraction, and **hard-blocked** from all AI filesystem tools (`read`, `ls`, `find`, `grep`, `pdf`, `show_image`) in `src/agent/tools/fs-shared.ts` (`tests/notes-privacy.test.ts`). Note: `components/notes-import.tsx` is unrelated (knowledge-graph file import).
- **Behavior:** Preserve YAML frontmatter (`lh_sessions`, `lh_parent`), conflict-checked saves, offline edit queue, non-destructive Split/Extract/Merge with 20s Undo, `obsidian://open` links on desktop, and `/data/vault` isolation on VPS.

## 3. Lesson Screen Additions (`@docs/fork/lesson.md`)

- **Scrolling into a check (`components/check-blank-space.ts`):** Pre-reserves open check height as blank space below the reading rest point and opens the waiting check when scrolled to the bottom.
- **Rest on open (`components/rest-on-open.ts`):** Keeps newly opened lessons settled cleanly at their resting point despite `content-visibility: auto` (`app/offscreen.css`).
- **Money vs. math:** Currency pairs in prose (`$50 ... $100`) must not render as LaTeX math (`isMoneyPair`), while genuine inline formulas continue rendering via KaTeX.
- **Dictation:** Preserve Firefox native-sample-rate fallback (`16kHz` worklet downsampling) and iOS backgrounded WebAudio recovery.
