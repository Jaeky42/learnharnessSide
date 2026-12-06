# History and records: Upstream in the fork: the 0.6.0, 0.7.0 and 0.8.0 merges, decisions, what was built, and the fork's edits to upstream files

## The 0.6.0 merge: how it was checked

- **Tests, typecheck, lint.** In the development sandbox every test passes except the four that fail there on untouched upstream too ("Known test failures in the development sandbox" in `docs/fork/development.md`).
- **The update, rehearsed with built copies** (the pre-merge fork built from its last commit, and this branch):
  1. old PC and old server, paired, two sessions and an old Tutor conversation file synced;
  2. **the server updated first:** the old PC reads "Update LearnHarness to continue syncing" and shows SYNC PAUSED; nothing changes on either side; the server's site works and shows the PC's sessions as held; the old Tutor files are gone from the server;
  3. **the PC updated too:** sync is back by itself, no discard notice, both session files still byte for byte what they were, the old Tutor files gone from the PC.
- **Between the two updated copies**, nobody pressing Sync now: a theme chosen on the server reached the PC in 4 s (the PC's model slots untouched); a custom theme imported on the PC reached the server at the next 10-second round, identical; a session with a picture inside a message was identical on both sides 2.5 s after the change; a hand-over from the online PC took 10 s; on the held session the PC showed the strip, the greyed bubble and greyed Cite and Ask, and the server refused a rename and a side question (409).
- **A Tutor answer during a hand-over**, with a slow stand-in model on the PC: the server's request read "handing over", then "finishing a reply", and the session moved when the answer ended, with the whole answer on both sides.
- **A real browser**, computer and iPhone size, dark and light theme: the Tutor (one scroll, highlight then Ask, a refusal coming back into the box, practice), Settings, the notes drawer, a plugin page on a phone.
- **A fresh reviewer** read the finished diff against the pre-merge docs for lost fork behaviour and found none. Its two findings are fixed: the Tutor's answers and the sync loop ("Sync (protocol 2)" in `docs/fork/upstream.md`), and the home screen's topic box, which sent on Enter on a touch phone although the phone's Enter rule names it (it was so before the merge too; it uses `enterSends` now).
- **The Windows workflow as a dry run** on this branch, and the server image workflow the same way (both publish only on a push).

## The 0.7.0 merge: how it went

- **Branch and commits** (all on `claude/upstream-0.6.0`, not pushed or shipped when this was written; the first is the merge, the rest are the fork's fixes on top, in order):
  1. `10443d2c` Merge upstream v0.7.0 (tag commit `0292b85b`).
  2. `2661e18a` GPT-6.2 stays in the ChatGPT model list.
  3. `653f7def` Off-screen rule: the newest turn is always drawn.
  4. `e6c9418b` Startup announcements are off in this app.
  5. `401b5279` Phone: Appearance shows only Compact session list of the three new rows.
  6. `25ef42dc` Touch: press and hold opens a session folder's menu.
  7. `c89defec` Folder delete fits sync: a named deletion, and sessions move here first.
  8. `ec2e2afd` Folder delete: refused while offline, and three review fixes.
- **The investigation:** five read-only workers looked at what upstream changed (159 commits since v0.6.0: 43 up to v0.6.1, 116 more; 252 files) against the fork's edits, before the merge was committed. The owner was then asked one question per decision ("The owner's decisions at the 0.7.0 merge" in `docs/fork/upstream.md`), the plan was approved ("yes i approve") and the build began at the owner's word ("build it on claude/upstream-0.6.0").
- **The trial merge** had 20 conflicted files; each kept both sides (37 files had been changed on both sides). Two conflicts forced owner decisions: the researcher's limit and the Claude Code Fable entry (decisions 2 and 7).
- **Hazards found before merging** (each would have gone unnoticed by the existing tests):
  - **GPT-6.2 would have vanished from the ChatGPT list.** Upstream 0.7.0 builds that list from the library's bundled OpenAI catalog alone (`getBuiltinModels`), bypassing the provider wrapper that added the two models. Fixed in `2661e18a`; a test now runs the real `refreshConnectionCatalog("chatgpt")`.
  - **The folder delete was unlogged.** `deleteFolderWithSessions` deleted the sessions' traces with no record of what was done, so the graph log would have carried the generic `rewrite` entries (the net nothing in the app produces). Fixed in `c89defec`: it is the named `delete-sources` entry every device repeats.
  - **A held session refused the folder delete.** The server refuses the whole delete when a session in the folder is held elsewhere, with the retired "Take it over" sentence. Fixed in `c89defec` and `ec2e2afd`: the sessions move here first.
- **What the merge commit says it did not do** (the later commits did, in order above): GPT-6.2, the folder delete and sync, the off-screen rule's exemption, startup announcements off, the phone's Appearance rows, press and hold on folders, and the docs. It also loaded upstream's saved model catalog in `instrumentation.ts` in its own `try`, listed the two new browser-storage keys as view state, and made the phone rule tolerate a navigator with no `userAgent`.
- **Test record of the merge commit:** typecheck and lint pass. 533 test files were run one at a time, `tests/safe-fetch.test.ts` left out as always in the sandbox: 7,349 tests pass, and the 4 failures are the known sandbox ones ("Known test failures in the development sandbox" in `docs/fork/development.md`).
- **Tests of the fix commits** (named in their messages; not re-run for this record):
  - `2661e18a`: `tests/extra-models.test.ts` (both GPT-6.2 ids once, no overlay-only id; an overlay row with a GPT-6.2 id once);
  - `653f7def`: `tests/offscreen-rule.test.ts` (every selector requires the attribute, the two specificity orders, a pin on upstream's attribute name in `components/chat.tsx` and `app/globals.css`) and `tests/offscreen-target.test.ts` (a jump into the newest turn). No browser run yet;
  - `e6c9418b`: `tests/startup-messages-off.test.ts`;
  - `401b5279`: `tests/appearance-phone.test.tsx`;
  - `25ef42dc`: `tests/touch-folders.test.tsx` (the real rows and `long-press.ts` with scripted touches);
  - `c89defec`, `ec2e2afd`: `tests/sync-folder-delete.test.ts` (both modes; both sides end with the same session files, folders and graph ledgers; a `delete-sources` entry and no `rewrite`; the route refuses a held session and deletes nothing) and `tests/folder-delete-ui.test.tsx` (named in `c89defec`; `ec2e2afd` added eight cases: the offline refusal, an all-local offline delete, no raised flag, the net's failure). Upstream's own folder-delete tests pass unchanged.
- **The independent review of the folder delete** (an Opus reviewer, read-only): the online path sound. Three fixes came from it (`ec2e2afd`): a failed move from the folder's box no longer raises the session's "move failed" flag, which left "This session couldn't be continued here." waiting in those lessons; `fetchHere`'s net answers the approved sentence when its move fails, where it used to return the server's retired "held by another device" text; and the offline refusal asks the server before moving anything, because a take-over that can't reach the server marks the session this PC's (`carryOn`), and the next Try again would then have deleted it. Limits it named that stay: "Rulings, limits and open items at the 0.7.0 merge" in `docs/fork/upstream.md`.
- **Not run, as of this record:** a browser (the check waiting behind Open on a wide screen, the off-screen rule with the newest turn drawn, the folder menus, the Appearance rows, the delete box), the packaged Windows app, a desktop as the deleting side through the real route, the real server, and the owner's devices. A second full independent test run was under way; its result is not recorded here.

## The 0.8.0 merge: how it went

- **Branch and commits** (all on `claude/great-babbage-8p0koc`, pushed there, **not shipped**: nothing went to `side-tutor` or to the server's branch; in order, on top of `e7bf362`):
  1. `fccb4f7` Merge upstream v0.8.0 (tag commit `0aecb368`; 44 commits and 222 files since v0.7.0; 38 files changed on both sides, 14 conflicted).
  2. `500e3de` Coding questions on the server: Python and SQL in the image, and an emptied environment for test programs.
  3. `5fb4c30` GPT-6.2: the fork's own entries go, the model library lists both now.
  4. `051b3b4` Phone and tablet after 0.8.0: a long Dictate reason shows whole, the New subfolder button, the iPad's plugin buttons.
  5. `c7a1932` Sync after 0.8.0: the probe hand-over recovery only where the session is held, and the activity feed reads no chat file.
  6. `f43bdf1` Test environment: the review's fixes (Windows profile folders, `taskkill`, the tests run in CI).
  7. `aee0b75` Coding questions: the runner passes the app's own type check (a cast, no run-time change).
  8. `f4de4c4` Coding questions on a phone.
  9. `c95994b` Sync: no wake for a session while it is being handed over.
- **The investigation:** five read-only agents examined the release against the fork's edits before any decision was taken. The owner was then asked one question per decision (seven for the merge, seven more for Coding questions: "The owner's decisions at the 0.8.0 merge" and "Coding questions: the owner's decisions" in `docs/fork/upstream.md`), the plan was approved ("yes i approve") and the owner asked for it all to be built overnight, to look at in the morning.
- **The trial merge** had 14 conflicted files; each kept both sides, except the two compaction files, which are upstream's (decision 2). They are listed in "The 14 conflicts of the merge" in `docs/fork/upstream.md`. `package-lock.json` was taken from upstream and the fork's lines re-added with `npx npm@11 install --package-lock-only` (npm 11.21.3); against upstream's lockfile it only adds lines, and `npm ci` and `npm run plugins:setup` exit 0.
- **What the merge turned into decisions or work** (read from the commits and the plan, not a record of who found each):
  - the community plugin catalog changes a recorded security fact (the app now downloads plugin code) and Restricted mode fences hand-copied plugins: put to the owner as decision 1;
  - upstream's compaction fix replaces the fork's: decision 2;
  - the extraction error line needed the fork's held-session answer: decision 7, conflict 14;
  - upstream's probe hand-over recovery assumes the copy holds the session (`c7a1932`), and a hand-over's release window left a gap (`c95994b`);
  - the activity feed would have read every chat file through that recovery (`listJobsForFeed`);
  - the model library 1.7.0 lists both GPT-6.2 models, so the fork's extras were dead code (`5fb4c30`).
- **Test record of the merge commit:** `npm run typecheck` clean; lint clean; 118 test files chosen for the merge run one at a time, all pass except `tests/extra-models.test.ts` (expected: removed in the next commit); `tests/render-markdown.test.tsx` passes (upstream's case with `$$` labels works with the fork's money rule). The selector audit of the fork's seven stylesheets and of `components/phone/*` found nothing renamed or removed in 0.8.0.
- **Tests of the later commits** (named by the workers; the figures below are theirs and were not re-run for this record):
  - `5fb4c30`: `tests/gpt-62-in-library.test.ts`;
  - `500e3de`, `f43bdf1`: `plugins/coding-questions/tests/test-environment.test.ts` (the pure function for `linux` and `win32`; real `node -`, `python3 -` and `sh -s` programs that cannot see a canary secret; each fails when the runner's `env` line is removed), `tests/server-image-languages.test.ts`, one changed case in `plugins/coding-questions/tests/runner.test.ts`;
  - `051b3b4`: `tests/phone-flashcards.test.ts`, `tests/phone-subfolder-button.test.ts`, `tests/tablet-top.test.ts`, `tests/phone-dictation-error.test.tsx`;
  - `c7a1932`, `c95994b`: `tests/sync-probe-handoff.test.ts` (9 cases), a case in `tests/chat-job-caches.test.ts`, `tests/sync-maps.test.ts`;
  - `f4de4c4` (each file one at a time): `tests/phone-coding-questions.test.tsx` 21 of 21, `tests/phone-plugins-ui.test.tsx` 35 of 35, `tests/phone-layout.test.ts` 71 of 71, `tests/keep-keyboard.test.ts` 21 of 21, `tests/phone-flashcards.test.ts` 19 of 19, `tests/phone-rich-code-blocks.test.tsx` 37 of 37, `tests/plugin-settings.test.tsx` 2 of 2, `tests/cloud-held-plugins-ui.test.tsx` 3 of 3, `tests/sync-plugins-gate.test.ts` 6 of 6, `tests/code-ligatures.test.ts` 5 of 5, `tests/coding-practice-flow.test.ts` 1 of 1, `tests/plugin-question-components.test.tsx` 52 of 52, `tests/plugin-problem-components.test.tsx` 15 of 15, `tests/pad-palm.test.ts` 11 of 11; ESLint on its files exits 0. After `aee0b75` the root `npm run typecheck` exits 0.
- **Two independent reviews** (read-only):
  1. **The test environment** (after `500e3de`): found that pointing the Windows profile folders at the workspace broke per-user tools on a learner's PC, that `taskkill` needed an absolute path and the same list, that the tests were not in CI, and that on Linux a program written to look can read the app's start-up environment from `/proc/$PPID/environ`. The first three are fixed in `f43bdf1`; the fourth is a limit the owner was told ("The test program's environment" in `docs/fork/plugins.md`).
  2. **The sync fixes** (after `c7a1932`): "sound", with one thing worth fixing, the release window, fixed in `c95994b`. It also noted (nothing to fix) that the catalog's routes are all behind `proxy.ts`'s matcher and so behind `serverGate`; that a plugin's own data is in neither Download my data nor the sync backups; and that the activity feed recovers a hand-over only while a lesson page is open.
- **Not run, as of this record:** the whole-suite run, the builds, a browser run of the round, a dry run of either workflow, the image build with Python and SQLite, the packaged Windows app, the real server, and the owner's devices. Their results are not recorded here yet.
