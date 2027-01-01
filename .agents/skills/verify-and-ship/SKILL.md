---
name: verify-and-ship
description: Verify LearnHarness changes, run standalone and browser checks, test two-copy Cloud Sync, or prepare and carry out explicitly authorized Windows and server releases.
---

# Verify and ship LearnHarness

Follow [AGENTS.md](../../../AGENTS.md) for task scope and approvals and the [review policy](../../../docs/fork/review-policy.md) for independent verification. Commands below use Bash from the repository root.

## Match checks to the change

- **Small fix.** Start with the specific regression test, for example `NODE_ENV=test npx tsx --test tests/side-tutor-install.test.ts` for Windows install settings. Expand coverage if the change affects other paths.
- **Documentation or automation.** Validate references, syntax and the behavior affected. For workflow edits, run the [release rule's contract tests](../../rules/electron-and-releases.md). An app build is unnecessary for instructions or filters alone.
- **Significant app change.** Run targeted tests, `npm test`, `NODE_OPTIONS="--max-old-space-size=4096" npm run typecheck` and `npm run lint`. Include relevant builds and browser checks. For timeouts in the plugin SDK type tests, follow [server CI](../../../.github/workflows/server-image.yml). Run the SDK files serially and run all six groups of remaining tests. The groups can run one at a time locally.

For a fresh dependency install, use `npm ci && npm run plugins:setup`. CI uses Node 26 and npm 11. Check the [development notes](../../../docs/fork/development.md) for environment-specific failures, memory limits, the Obsidian test CLI and Docker isolation. Record every skipped check and reason.

Run affected suites outside the root test glob separately.

```bash
NODE_ENV=test npx tsx --test plugins/coding-questions/tests/test-environment.test.ts plugins/coding-questions/tests/runner.test.ts
node --test plugins/flashcards/tests/store.test.cjs plugins/flashcards/tests/backend.test.cjs
python3 -B -m unittest discover -s tests/skills -v
```

## Build and exercise changed flows

Run `npm run build && node scripts/build-server.mjs` before using the standalone server. The second step packages core plugins and checks for data and credentials. On refusal, investigate the trace and rebuild in a clean environment. Preserve existing data and secrets. Use `npm run gateway:build` for gateway or maker changes and `node scripts/smoke-server.mjs --electron` for Electron packaging checks.

Keep build copies and large temporary files on disk. On Linux check the mount with `findmnt -T /var/tmp` before setting `TMPDIR`. On this host `/tmp` is RAM-backed. Multiple copies on disk are fine. Check memory headroom before running heavy jobs together.

For a local server-mode browser run, use a free port and a unique scratch directory outside the checkout.

```bash
scratch="$(mktemp -d)" &&
  mkdir "$scratch/secrets" &&
  cp -R tests/fixtures/golden-data "$scratch/data" &&
  NODE_ENV=production LH_SERVER_MODE=1 HOSTNAME=127.0.0.1 PORT=3100 \
    LH_DATA_DIR="$scratch/data" LH_AUTH_FILE="$scratch/secrets/auth.json" \
    node .next/standalone/server.js
```

Open `http://localhost:3100` and use the local setup code privately. Exercise the affected flows at desktop and phone widths (390 × 664 CSS pixels). Distinguish emulation from physical-device results. For [two-copy sync](../../../docs/fork/development.md#two-copies-for-a-sync-run), give each copy its own port, data and auth paths. Stop only processes you started and clean up only your scratch files.

## Finish locally

Check `git status --short` and the actual diff, including generated changes to `AGENTS.md` or `next-env.d.ts`. Preserve the managed Next.js block and unrelated edits. Report commands, outcomes and gaps. By default only the lead commits verified task changes locally. End there unless the owner explicitly authorizes further action.

## Ship the approved release

Follow [the shared approval rules](../../../AGENTS.md#finish-locally). Only the lead ships. A request to push the release covers the intended publication, deployment and verification for the named targets. State the commit, branches and effects, then proceed without another prompt.

- Check [status](../../../docs/fork/status.md) and both workflows for triggers, filters and active runs. A separate `workflow_dispatch` needs authorization. It can cancel a release on the same ref, so use a working branch for dry runs.
- For a transient failure, check the tip and competing runs. Retry only the failed jobs once if doing so cannot duplicate publication. Before retrying a deployment, check for detached or completed work on the host. Follow [the same-release recovery steps](../../../docs/fork/releases.md#release-approvals-and-routine-recovery) if GitHub cannot connect. Verify the running app, managed accounts and site.
- Use fast-forwards only. For a shared release, both branches must receive the same commit. Check the full commit range for skip instructions such as `[skip ci]` before each push. See [the release filters](../../../docs/fork/releases.md#auto-updates-and-the-release-workflow) for handling a skipped update separately.
- `claude/pensive-goldberg-7dty2m` builds the `:dev` image and automatically updates the live server. `side-tutor` publishes the Windows auto-update and the `:latest` image.
- For a sync protocol increase, complete the [backup and update sequence](../../../docs/fork/releases.md#updating-the-server-and-the-pc-together). Ship the server first and confirm deployment succeeded before advancing Windows.
- Confirm actual CI and deployment outcomes. Record releases in [status](../../../docs/fork/status.md) and the [ship log](../../../docs/fork/history/ship-log.md) with branch, commit, release, approval and rollback path. Give the owner a short device checklist.
