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
- Both release workflows skip pushes confined to `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.agents/**`, `.claude/agents/**`, `.claude/settings.json`, `.codex/agents/**` and `docs/**`. Including any other path, such as `src/agent/**`, `skills/**`, a test or the workflow itself, keeps the normal release triggers active. See `tests/agent-workflow.test.ts`.
- **Before a release push**, check the full range of incoming commit messages for [GitHub Actions skip instructions](https://github.blog/changelog/2021-02-08-github-actions-skip-pull-request-and-push-workflows-with-skip-ci/). A marker such as `[skip ci]` in any commit can suppress the whole push, even when a later commit changes the app. Keep the skipped update in a separate, explicitly approved push to each target before pushing a release. Agent-only changes covered by the filters need no marker.
- On a qualifying push to `side-tutor`, `.github/workflows/side-tutor-windows.yml` runs the following steps.
  1. Two Windows runners independently install dependencies, prepare plugins and stamp the same version using the upstream major and minor plus the workflow run number. The v0.9.3 merge produced Windows `0.9.64` in run 64. Keep `0.9.3` in the repository.
  2. **Windows tests** runs the Side Tutor, notes, sync, account, Flashcards and Coding Questions checks. This includes the Windows process environment checks in [the plugin tests](../../plugins/coding-questions/tests/test-environment.test.ts). At the same time, **Windows build** runs the native renderer tests, builds the app, packages the installer and smoke-tests the server and packaged app. The build runner fetches Electron during plugin setup and waits for both tasks before testing. The native tests and the server smoke test use that same binary.
  3. The build runner checks the standalone manifest, compiled Settings version and homepage, packaged update feed, package name and version. Before uploading any installer, it [checks the test result](../../scripts/wait-for-windows-tests.mjs) for this workflow run and commit. Failed, cancelled or skipped tests, incomplete API results and timeouts block upload. A retry of a failed build can reuse successful tests from the same run. The latest test attempt takes precedence.
  4. Both push and manual runs attach the verified installer, blockmap and `latest.yml` for 30 days. Only a push still at the tip of `side-tutor` can publish the GitHub Release.
- **Manual checks.** With owner approval, use `workflow_dispatch` on a working branch. The Windows workflow tests, builds and attaches the installer to the run. The server workflow builds and smoke-tests the image. Publication and deployment require a push. Check for active runs first. Each workflow cancels its previous run on the same ref, so starting a manual check there can interrupt a release.
- The Coding Questions process-cleanup check stays mandatory. On Linux a terminated process can disappear between the first PID check and `ps`. When `ps` reports no matching process, the test verifies that the OS now returns `ESRCH`. A live process still fails the test. The runner and its 30-second deadline are unchanged.
- `LH_BUILD_VERSION` / `LH_BUILD_HOMEPAGE` (next.config.ts) make Settings show the stamped version and link release notes to this fork.
- **Startup announcements are off** (owner's decision at the 0.7.0 merge; "The owner's decisions at the 0.7.0 merge" in `docs/fork/upstream.md`). Upstream's packaged desktop app asks `https://learnharness.ai/startup-messages.json` at every launch and shows the newest message once (`electron/startup-messages.cjs`). Those messages are written for the official app; Side Tutor updates itself from this fork's releases. Chosen over keeping the feed and over a feed of the fork's own.
  - **What was done:** in `electron/main.cjs` (`FORK (startup announcements off)`) the main process never starts the feed, so no request is made and no dismissal file is written. Upstream's `startup-messages.cjs`, the two IPC handlers (`lh:startup-message:take` and `:dismiss`, which now answer "no message"), `electron/preload.cjs` and the renderer's box (`components/startup-message.tsx`) stay in place, unused, so later upstream releases merge cleanly. Browser and server mode never had the feed.
  - **Pinned by** `tests/startup-messages-off.test.ts` (it reads the main process's source and fails if it can start the feed). Upstream's own `tests/startup-messages.test.ts` still runs, with its notifier-workflow case skipped while upstream's `notify-website.yml` is absent (since the 0.8.0 merge only that one: upstream's v0.8.0 deleted `notify-website-announcement.yml` too, and its new case, "has exactly one publication-only, tag-only website notifier", is taken as it is).
  - **Upstream's 0.8.0 additions to the shell** (nothing of the fork's in them; the fork's `FORK (startup announcements off)` and `isObsidianOpenLink` edits in `electron/main.cjs` and `pendingCallbackOrigin` in `electron/chatgpt.cjs` are intact): a `lh:plugins:open-folder` handler in `electron/main.cjs` with `openPluginsFolder` in `electron/preload.cjs`, and `electron/desktop-entry.cjs` (AppImage menu entries after a self-update: Linux only, harmless on Windows and in the server image). Not checked in the packaged Windows app.
  - **Not checked:** the packaged Windows app itself (that no request is made and the box never shows).
- **Upstream's workflows are deleted** (decision 18 of the 0.6.0 merge, extended at the 0.7.0 merge to `notify-website-announcement.yml` and at the 0.8.0 merge to `discord-progress.yml`). Upstream v0.8.0 also deleted `notify-website-announcement.yml` itself, so that one is no longer a fork deletion. The fork keeps two workflows, `side-tutor-windows.yml` and `server-image.yml`.
- To pick up upstream: merge the new upstream release into the fork's history (as `git merge v0.6.0`, then `git merge v0.7.0` were, on `claude/upstream-0.6.0`, and `git merge v0.8.0` was, on `claude/great-babbage-8p0koc`), then fast-forward both release branches to that commit, with the owner's approval. So far both release branches have only ever moved by fast-forward, the 0.8.0 round's ship (both to `bd47a3f`, release 0.8.57) included.

### Packaging and build caches

The Windows runner uses 7-Zip level 3 for the inner installer payload. The differential NSIS format, blockmap, installation directory, feed, signing configuration and per-user update behavior are unchanged. The full installer can be larger, and the first update across compression levels may need more replacement blocks. The outer artifact uses no additional compression. A packaging failure gets up to two retries with a 30-second pause before each retry.

Both workflows key their setup-node download caches on the root and plugin lockfiles. Every build and test job runs `npm ci` and [plugin setup](development.md), including inside Docker for the image job. The compiler cache for each platform contains only `.next/cache/.tsbuildinfo` and `.next/cache/turbopack`. The Linux typecheck job has a separate `tsconfig.tsbuildinfo` cache. A cache hit never skips a build or check. Lockfile and compiler configuration changes select a new cache. Bump the corresponding key prefix to discard a bad seed.

The Docker build takes its compiler input from a [named context](https://docs.docker.com/reference/cli/docker/buildx/build/#build-context). A local build starts with an empty stage. On a miss the runner exports only the compiler files from the build stage to a temporary directory. Failure to export a complete cache produces a warning. Failure to build, verify the stamp or run the smoke tests blocks publication. The final stage still copies the curated standalone server and gateway bundles. Keep dependency trees, runtime configuration, credentials, standalone output, installers and image layers out of the caches.

### Comparing release timings

Compare from the first runner start through installer upload on Windows. On Linux use the later of the image checks and the last quality job. Report queue time, cache saves, push-only publication and deployment separately. A manual check does not measure the deployment path. Look for actual cache hits in the logs and compare the same stages across runs.

On `ac083418`, [Windows run 70](https://github.com/Jaeky42/learnharnessSide/actions/runs/52477657241) took 6m13s to upload, including 98s of packaging. [Linux run 166](https://github.com/Jaeky42/learnharnessSide/actions/runs/52477657622) took 5m11s to finish the required checks. The image itself finished testing 21s earlier. These are single-run baselines. Runner and network variation can be substantial.

In a local compression test with the 0.9.70 payload, level 3 took 62s and produced a 193.6 MB archive. Level 9 took 187s and produced a 178.5 MB archive. All 9,525 extracted files matched by SHA-256. These timings cover only the inner archive on a CPU-limited Linux host.

### Windows timing baseline

The [five Windows pushes](https://github.com/Jaeky42/learnharnessSide/actions/workflows/side-tutor-windows.yml) from 0.9.64 through 0.9.68 took 6m26s, 8m26s, 6m11s, 6m35s and 8m35s from run creation to completion. All passed on the first attempt. The median was 6m35s. The four test groups moved off the build runner took 56–80 seconds (median 67 seconds). The second runner repeats setup, increasing total runner time. Compare elapsed time and combined job durations separately.

## Linux release checks

The server workflow starts nine Linux jobs. Six split the app tests, one runs the plugin SDK type tests serially, one runs typechecking, Python skill tests, Coding Questions tests and lint, and one builds the image. Each gets its own checkout. Lint runs alongside the Coding Questions tests, which exercise a real 30-second timeout. A failure in either command fails the job. Two concurrent server runs plus the two Windows jobs fit within [GitHub Free’s 20 standard jobs](https://docs.github.com/en/actions/reference/limits) when the account has no other jobs running. The push-only quality gate reuses capacity freed by completed checks.

The runner fetches Caddy during the image build. It runs the single-copy smoke and multi-account checks in parallel on separate networks and waits for both to finish. The multi-account test copies the deployment stack into the runner's temporary directory. A [Compose override](https://docs.docker.com/reference/compose-file/merge/#replace-value) there lets Docker choose free loopback ports for Caddy. The readiness probe and crossing tests use that stack's HTTPS port and trust its local CA. Production keeps ports 80 and 443.

The image stays on its original runner through the smoke and multi-account tests. The workflow never uploads a candidate image as an artifact or pushes a staging tag. On pushes, GitHub schedules **Quality gate** only after the entire quality matrix succeeds. The image runner [checks the job results](../../scripts/wait-for-server-quality.mjs) every two seconds for up to two minutes, then every ten seconds until that gate and all eight checks succeed for the same run and commit. A failed, cancelled or skipped check blocks publication. An API error or timeout also blocks it. The image runner can spend additional runner minutes waiting, and a failing check can leave a completed image build unused.

Only the image job can write packages. Before login it verifies both local tags still identify the image tested and the branch tip still matches the commit. Only a push to the live branch can deploy, after both the gate and image job succeed. Manual runs build and test without waiting for a publication signal, logging in, pushing or deploying.

On a [routine failed-job retry](../../AGENTS.md#finish-locally), the runner checks both the full job history and the [current attempt](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt). The newest result for each job counts. An image-only retry can reuse a green gate from the same run if the previous image job failed. Any repeated quality check needs a new successful gate. Retrying the image job always rebuilds and tests the image on a fresh runner.

For a local coverage check, run `NODE_ENV=test npx tsx --test tests/server-image-shards.test.ts` after dependency and plugin setup. The SDK tests and the six groups must cover every root `tests/*.test.ts` and `tests/*.test.tsx` file exactly once. The separate plugin and Python suites remain outside that list.

To inspect one group, run `node scripts/server-image-shards.mjs 1` from the repository root, substituting `2` through `6` for the others. The group containing `tests/obsidian-sync.test.ts` needs `LH_TEST_OB_CLI` set to the pinned program's `cli.js` for the end-to-end cases. Follow the [workflow's install step](../../.github/workflows/server-image.yml) to match CI.

Use Bash and Node 26 to run a group in the same order as CI. The [runner](../../scripts/run-server-image-tests.mjs) passes explicit paths to the Node test API so long suites can start early. Launch it through `npx tsx` so the plugin installation test can find npm. The group testing the headless helper resolves Electron first to keep any download outside its five-second test timeout.

```bash
(
  set -e
  list=$(mktemp)
  trap 'rm -f "$list"' EXIT
  node scripts/server-image-shards.mjs 1 > "$list"
  mapfile -t files < "$list"
  if grep -Fxq 'tests/headless-helper-lifecycle.test.ts' "$list"; then
    node -e "const fs = require('node:fs'); fs.accessSync(require('electron'), fs.constants.X_OK)"
  else
    test "$?" -eq 1
  fi
  NODE_ENV=test npx tsx scripts/run-server-image-tests.mjs "${files[@]}"
)
```

### Timing baseline

The [server image runs](https://github.com/Jaeky42/learnharnessSide/actions/workflows/server-image.yml) on the live branch from 6–12 December 2026 included five successful pushes (141, 145, 147, 152 and 154). Their median elapsed time was 17m47s. The median quality job took 11m47s, including 7m59s in the main test step. Splitting the tests adds three runner setups. Compare elapsed time **and** total runner minutes when evaluating the change. Record retries separately so a late failure does not look like a slow image build.

Across the same seven pushes, all seven `:latest` builds failed on the first attempt. Five hit the Linux cleanup assertion, including [run 153](https://github.com/Jaeky42/learnharnessSide/actions/runs/48904037998/attempts/1). The six successful [Windows runs](https://github.com/Jaeky42/learnharnessSide/actions/workflows/side-tutor-windows.yml) took a median of 7m30s. The app build and installer packaging each took about 85 seconds. Windows runs independently of Linux.

### First parallel checks

On 28 December 2026, all four Linux runners started within four seconds of each push. The last required check finished 6m46s after [live run 157](https://github.com/Jaeky42/learnharnessSide/actions/runs/52407887399) began and 7m00s after [run 158 for `:latest`](https://github.com/Jaeky42/learnharnessSide/actions/runs/52407889632) began. Each app runner received 217 files. The first group took longest on both branches.

The four live checks used a combined 21m02s of runner time. The single check in [the previous live release](https://github.com/Jaeky42/learnharnessSide/actions/runs/52242554891) used 12m52s and finished 12m55s after the push. These are observed job durations before billing adjustments. Compare several releases before treating the first result as typical.

## Which branch feeds what

- **Which branch changes what, from now on:**
  - a qualifying push to `side-tutor` publishes a desktop release and builds the server image `:latest`. The owner's request to push authorizes that release.
  - the owner's server follows `LH_CHANNEL=dev`, which is built from `claude/pensive-goldberg-7dty2m`. A change the server should get must be pushed there; a change both should get goes to both branches, kept at the same commit.
  - Moving the server to `latest`, so one branch feeds both, is the owner's call and hasn't been asked.
  - **Shipping to the server's branch puts a change on the owner's server at once.** The 0.8.0 round went that way: the push to `claude/pensive-goldberg-7dty2m` was deployed about 30 seconds after the image was published, and 0.8.0 and Coding questions (Python and SQLite in the image, the catalog) were live on the server then.
  - Check [status.md](status.md) for the latest shipped revision and compare the actual branch tips before a fast-forward. In the 0.8.0 round, both branches received `bd47a3f` from `claude/great-babbage-8p0koc`. Both images were built from that commit after a retry for `:latest`. The Windows bundle gained the voice code with no talk control.
  - **A qualifying push to `claude/pensive-goldberg-7dty2m` updates the owner's server automatically** a few minutes after its image is published ("Updating from GitHub after a push" in `docs/fork/server.md`; the owner set the deploy key up, and its first run worked). The 4 am timer and the owner's own update still work as before.
- **The two sides must speak the same sync protocol version** (1 in release 0.5.6; **2 from the upstream 0.6.0 merge on**, see `docs/fork/upstream.md`; **3 with Flashcards sync**, see "Flashcards sync" in `docs/fork/cloud-sync.md`; **still 3 at the upstream 0.7.0 and 0.8.0 merges**, which change no wire format, chat format or Flashcards file, so the server and a PC can be updated in either order). A change that raises it has to reach the server and the desktop together, or sync pauses until both are updated.

## Release approvals and routine recovery

Under [the shared rules](../../AGENTS.md#finish-locally), “push it to both branches” covers the verified commit on both targets, including publication, deployment and verification. Follow any narrower instructions. A request to push only `side-tutor` never authorizes a live deployment. Workers never ship.

The lead can retry only the failed jobs once for a transient failure. Check the remote tip, active runs and published outputs first. Stop if a retry could publish twice, undo a newer release or bypass a failed check.

**Before any deployment retry**, check for work already running or finished on the intended host. The update script keeps working after an SSH disconnect. Its lock can queue a second update. Check the lock, latest update status, checkout and running image without exposing private logs. If an update is running, follow it to completion. If the release is already live, verify it and stop. Resolve uncertainty before retrying.

If GitHub still cannot connect over SSH, the lead can finish the **same approved live deployment** without another prompt. Use these checks in order.

1. Confirm that the required checks passed, the image published and only the connection failed. Match the live branch tip to the full approved commit. Match both `:dev` and the commit-specific tag to the digest published by that run.
2. Use existing access on the intended host. Confirm `LH_CHANNEL=dev` explicitly and require a clean deployment checkout on `claude/pensive-goldberg-7dty2m` that can fast-forward to the approved commit. Stop if the channel is unset or different. Recheck for a running or completed update.
3. As the deployment user, run `cd ~/learnharnessSide/deploy && sh ./ci-update.sh` once. Keep its lock, fast-forward checks and normal update process. Respect the sync protocol sequence below.
4. Check the resulting checkout, running image for the owner and all managed copies, and HTTPS login response. Report the GitHub result separately from the live result. A working login page alone cannot confirm that every account updated.

If the evidence is inconclusive, investigate before proceeding. Ask before expanding scope to another commit or target, a new workflow dispatch, or changes to permissions, configuration or data. Do not change access settings to get around a failed connection.

## Updating the server and the PC together

- **Version rule:**
  - The desktop and server exchange a sync protocol version on every sync.
  - If they don't match, sync **pauses**: the desktop keeps working locally and shows "Update the server to continue syncing" (or "Update LearnHarness to continue syncing" when the app is the older side).
  - Releases that change a data format are marked, so they're never applied to only one side.

A protocol increase pauses sync until both sides are updated. No data is discarded during the pause. Use the same commit on both branches and deploy to the server first.

1. The official LearnHarness app stays closed until the end: it shares the data folder, and once updated it writes format 2 without knowing about sync or held sessions.
2. In Side Tutor: Settings → Cloud → Sync now, until "Up to date". No reply or helper left running.
3. A copy of the PC's data folder and of the server's data, by hand. Format 2 is one-way, and the automatic backup was made only once, at the first sync.
4. Once the owner approves the release and protocol change, fast-forward `claude/pensive-goldberg-7dty2m` to the release commit. Confirm publication, deployment and site health before continuing. Use the [recovery steps](#release-approvals-and-routine-recovery) if needed. During the gap, the PC shows SYNC PAUSED. Avoid continuing a session held by the PC on another device.
5. If Windows was included in that approval, fast-forward `side-tutor` to the same commit without asking again. Otherwise get approval for Windows first. Confirm that the release published. After the app updates at its next start, check that Settings → Cloud reads "Up to date".
6. Plugins are off by default and per device: switch the same ones on in both places, from a computer.

**Protocol 3 (Flashcards sync)** means the same: both sides must be updated, the server first, or all sync pauses, with nothing discarded. The steps above apply again as they stand. The round changes no file format (the chat record stays at 2, Flashcards' file at 1); only the protocol rises. Step 3's copy by hand covers Flashcards too; its own automatic backup is made once, right before each side's first Flashcards exchange. Steps 4 and 5 were done (both were fast-forwards), and the server has been updated since (the switch-over to several accounts: "everything works great"; `docs/fork/history/ship-log.md`). The PC updates itself at its next start; the docs record no word from the owner on that update by itself.
