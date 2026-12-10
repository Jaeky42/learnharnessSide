# Releases: the Windows app, the branches and the update order

## The separate Windows app

- `electron-builder.side-tutor.yml` extends `electron-builder.yml` with:
  - its own appId (`com.learnharness.SideTutor`), productName and executable (`LearnHarnessSideTutor.exe`);
  - its own **package name**, `learnharness-side-tutor`.
- **Why the package name matters:** a one-click per-user NSIS install names its folder after package.json `name`, not productName (app-builder-lib `getWindowsInstallationDirName`). With the upstream name, the side tutor overwrote the official app in `%LOCALAPPDATA%\Programs\learnharness`, and either uninstaller deleted both. It now installs to `%LOCALAPPDATA%\Programs\learnharness-side-tutor`. Pinned by `tests/side-tutor-install.test.ts` and a CI check.
- It shares the official app's data folder (`%APPDATA%\LearnHarness`) on purpose, because `electron/main.cjs` pins `app.setName("LearnHarness")`. Because of that, the two apps can't run at the same time (shared single-instance lock).
- NSIS never deletes app data on uninstall.
- The installer is unsigned (SmartScreen: More info → Run anyway).

## Auto-updates and the release workflow

- The update feed is this fork's GitHub Releases (`publish` in the side config: provider github, owner Jaeky42, repo learnharnessSide, releaseType release).
- `publish` **must stay a single object**. The `extends` merge concatenates arrays (builder-util-runtime `deepAssign`), so a list would keep the official feed first.
- `.github/workflows/side-tutor-windows.yml` runs on every push to `side-tutor`, in this order:
  1. Stamps version `<major>.<minor>.<run number>` into the runner's package.json (never committed). electron-builder 26 has no `--em` flag. Since the 0.8.0 merge `package.json` says 0.8.0, so releases read 0.8.<run number> from release 0.8.57 on (the first, from run 57 on `side-tutor`; they were 0.7.<run number> before it and 0.6.<run number> before 0.7.0). The update check compares versions, so 0.8.x is newer than 0.7.x; the workflow's "Packaged app updates from this fork" step passed for 0.8.57, and nobody has run the packaged app's own update by hand. Nothing is hard-coded to 0.7 in the workflows (they stamp `<major>.<minor>.<run number>`).
  2. Runs the side-tutor, notes and cloud sync tests on Windows (and, since the 0.8.0 round, the Coding questions test environment: the step "Coding questions test environment on Windows" runs `plugins/coding-questions/tests/test-environment.test.ts`, the only place the Windows behaviour of the test program's environment is observed; it ran for the first time at the 0.8.0 round's ship (run 57) and passed; "The test program's environment" in `docs/fork/plugins.md`), builds, and smoke-tests the server and the packaged app.
  3. Checks that the packaged `app-update.yml` points at this fork and that the package name and version are right.
  4. Only then publishes a GitHub Release (`gh release create`, with the installer, blockmap and latest.yml).
- Pushes that only change `GEMINI.md`, `CLAUDE.md`, `.agents/**` or `docs/**` don't run the workflow.
- **A dry run:** started by hand (`workflow_dispatch`) on any branch, the workflow does everything except the last step. It tests, builds and attaches the installer to the run, and publishes no release. Used to check the cloud sync branch on Windows before its merge. In the server image workflow a run started by hand likewise builds and smoke-tests the image and neither publishes it nor deploys (the publish step and the `deploy` job run only on a push), so a dry run is safe for the owner's server.
- **A step that failed once** (the 0.8.0 round's ship, 2026-12-06): the image workflow's quality job, step "Coding questions runner and test-environment tests", failed on one case of upstream's `plugins/coding-questions/tests/runner.test.ts` ("kills the ordinary process tree and cleans only its attempt": a process still running right after the SIGKILL). The same commit had passed it on the server's branch and in the development sandbox; it is read as a timing race in upstream's test, **not reproduced**. A failed quality job publishes and deploys nothing, so the way out is a re-run of the failed job, which passed. Whether to make the step tolerant of it or to report it upstream is not decided (`docs/fork/status.md`, "Waiting for the owner"; `docs/fork/history/ship-log.md`).
- `LH_BUILD_VERSION` / `LH_BUILD_HOMEPAGE` (next.config.ts) make Settings show the stamped version and link release notes to this fork.
- **Startup announcements are off** (owner's decision at the 0.7.0 merge; "The owner's decisions at the 0.7.0 merge" in `docs/fork/upstream.md`). Upstream's packaged desktop app asks `https://learnharness.ai/startup-messages.json` at every launch and shows the newest message once (`electron/startup-messages.cjs`). Those messages are written for the official app; Side Tutor updates itself from this fork's releases. Chosen over keeping the feed and over a feed of the fork's own.
  - **What was done:** in `electron/main.cjs` (`FORK (startup announcements off)`) the main process never starts the feed, so no request is made and no dismissal file is written. Upstream's `startup-messages.cjs`, the two IPC handlers (`lh:startup-message:take` and `:dismiss`, which now answer "no message"), `electron/preload.cjs` and the renderer's box (`components/startup-message.tsx`) stay in place, unused, so later upstream releases merge cleanly. Browser and server mode never had the feed.
  - **Pinned by** `tests/startup-messages-off.test.ts` (it reads the main process's source and fails if it can start the feed). Upstream's own `tests/startup-messages.test.ts` still runs, with its notifier-workflow case skipped while upstream's `notify-website.yml` is absent (since the 0.8.0 merge only that one: upstream's v0.8.0 deleted `notify-website-announcement.yml` too, and its new case, "has exactly one publication-only, tag-only website notifier", is taken as it is).
  - **Upstream's 0.8.0 additions to the shell** (nothing of the fork's in them; the fork's `FORK (startup announcements off)` and `isObsidianOpenLink` edits in `electron/main.cjs` and `pendingCallbackOrigin` in `electron/chatgpt.cjs` are intact): a `lh:plugins:open-folder` handler in `electron/main.cjs` with `openPluginsFolder` in `electron/preload.cjs`, and `electron/desktop-entry.cjs` (AppImage menu entries after a self-update: Linux only, harmless on Windows and in the server image). Not checked in the packaged Windows app.
  - **Not checked:** the packaged Windows app itself (that no request is made and the box never shows).
- **Upstream's workflows are deleted** (decision 18 of the 0.6.0 merge, extended at the 0.7.0 merge to `notify-website-announcement.yml` and at the 0.8.0 merge to `discord-progress.yml`). Upstream v0.8.0 also deleted `notify-website-announcement.yml` itself, so that one is no longer a fork deletion. The fork keeps two workflows, `side-tutor-windows.yml` and `server-image.yml`.
- To pick up upstream: merge the new upstream release into the fork's history (as `git merge v0.6.0`, then `git merge v0.7.0` were, on `claude/upstream-0.6.0`, and `git merge v0.8.0` was, on `claude/great-babbage-8p0koc`), then fast-forward both release branches to that commit, with the owner's approval. So far both release branches have only ever moved by fast-forward, the 0.8.0 round's ship (both to `bd47a3f`, release 0.8.57) included.

## Which branch feeds what

- **Which branch changes what, from now on:**
  - a push to `side-tutor` publishes a desktop release (and builds the server image `:latest`). It still needs the owner's approval every time;
  - the owner's server follows `LH_CHANNEL=dev`, which is built from `claude/pensive-goldberg-7dty2m`. A change the server should get must be pushed there; a change both should get goes to both branches, kept at the same commit.
  - Moving the server to `latest`, so one branch feeds both, is the owner's call and hasn't been asked.
  - **Shipping to the server's branch puts a change on the owner's server at once.** The 0.8.0 round went that way: the push to `claude/pensive-goldberg-7dty2m` was deployed about 30 seconds after the image was published, and 0.8.0 and Coding questions (Python and SQLite in the image, the catalog) were live on the server then.
  - **The two release branches are at the same commit**, `bd47a3f`, with the session branch `claude/great-babbage-8p0koc` (a docs-only ship record may follow on them, which builds nothing). The voice work, which was on the server's branch only, reached `side-tutor` with the 0.8.0 round, so the Windows app's bundle carries it and shows no talk control. Both images, `:dev` and `:latest`, were built from `bd47a3f` (`:latest` after a re-run: "A step that failed once" above).
  - **A push to `claude/pensive-goldberg-7dty2m` updates the owner's server by itself** a few minutes after its image is published ("Updating from GitHub after a push" in `docs/fork/server.md`; the owner set the deploy key up, and its first run worked). The 4 am timer and the owner's own update still work as before.
- **The two sides must speak the same sync protocol version** (1 in release 0.5.6; **2 from the upstream 0.6.0 merge on**, see `docs/fork/upstream.md`; **3 with Flashcards sync**, see "Flashcards sync" in `docs/fork/cloud-sync.md`; **still 3 at the upstream 0.7.0 and 0.8.0 merges**, which change no wire format, chat format or Flashcards file, so the server and a PC can be updated in either order). A change that raises it has to reach the server and the desktop together, or sync pauses until both are updated.

## Updating the server and the PC together

- **Version rule:**
  - The desktop and server exchange a sync protocol version on every sync.
  - If they don't match, sync **pauses**: the desktop keeps working locally and shows "Update the server to continue syncing" (or "Update LearnHarness to continue syncing" when the app is the older side).
  - Releases that change a data format are marked, so they're never applied to only one side.

A release that raises the sync protocol means both sides must be updated, or sync pauses (nothing is discarded while it is paused). The same commit goes to both branches, the server's first. The steps, as written for protocol 2 (the upstream 0.6.0 merge):

1. The official LearnHarness app stays closed until the end: it shares the data folder, and once updated it writes format 2 without knowing about sync or held sessions.
2. In Side Tutor: Settings → Cloud → Sync now, until "Up to date". No reply or helper left running.
3. A copy of the PC's data folder and of the server's data, by hand. Format 2 is one-way, and the automatic backup was made only once, at the first sync.
4. Push to the server's branch (owner's approval). The image builds; the owner updates the server and checks the site from the phone. Meanwhile the PC shows SYNC PAUSED and "Update LearnHarness to continue syncing". Don't continue a session the PC holds on another device during this gap (since seamless sessions there is no Take over: typing there moves the session).
5. Push the same commit to `side-tutor` (owner's approval). The release builds; the app installs it at its next start. Settings → Cloud reads "Up to date" again.
6. Plugins are off by default and per device: switch the same ones on in both places, from a computer.

**Protocol 3 (Flashcards sync)** means the same: both sides must be updated, the server first, or all sync pauses, with nothing discarded. The steps above apply again as they stand. The round changes no file format (the chat record stays at 2, Flashcards' file at 1); only the protocol rises. Step 3's copy by hand covers Flashcards too; its own automatic backup is made once, right before each side's first Flashcards exchange. Steps 4 and 5 were done (both were fast-forwards), and the server has been updated since (the switch-over to several accounts: "everything works great"; `docs/fork/history/ship-log.md`). The PC updates itself at its next start; the docs record no word from the owner on that update by itself.
