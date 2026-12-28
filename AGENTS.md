<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- FORK (coding workflow) -->
# Working on LearnHarness Side Tutor

This is the shared workflow for Codex, Claude Code and Gemini. The lead owns decisions with the user, integration and the final local commit. **If you received a worker brief, follow the worker boundaries below.**

## Start with the request

1. Check the current branch and `git status --short --branch`. Preserve existing edits and staged work. Trace the relevant code, tests and recorded decisions before proposing changes.
2. Use [the fork map](docs/fork/README.md) to find the relevant topic and [current status](docs/fork/status.md). Read only the sections needed. Check matching `.agents/rules/` for subsystem constraints even if your tool doesn't load them automatically.
3. Pick the path below by impact. A one-line deployment, privacy or sync change can be high risk.

| Request | Lead's next step |
| --- | --- |
| Question, review or investigation | Return findings with evidence. Leave the tree unchanged. |
| Clear, local, low-risk fix with an established outcome | Proceed directly. The lead can handle a tiny fix. Use focused checks. |
| An unresolved material choice | Ask one question at a time using the host's question tool or chat. Give a recommendation and tradeoffs. Pause affected work until answered. |
| Larger or risky change | Present scope, intended behavior, affected interfaces, risks and acceptance checks. Get explicit plan approval **before edits**. |

The owner decides product behavior, UX, wording, scope, public contracts, storage formats, privacy and consequential operational tradeoffs. Respect approved decisions. Resolve routine implementation details from project conventions. A design answer alone doesn't approve a plan. Reopen a decision only when new evidence changes it.

## Coordinate and verify

- For substantive changes, **delegate implementation to workers** and **assign a separate agent to verify the integrated change**. Use an independent specialist review for high-risk work. Follow [the handoff and review guide](docs/fork/review-policy.md) for assignments, evidence, fallback and repairs.
- Give each writer exclusive files, agreed interfaces, acceptance criteria and checks. Parallelize only independent work. The lead resolves conflicts and checks the actual diff against the request.
- **Workers** stay within the brief. Return results and blockers to the lead. Never delegate further, stage, commit, push, open PRs or deploy. Reviewers and verifiers leave source files untouched. Escalate material decisions to the lead.
- After `npm ci`, run `npm run plugins:setup`. Use [verify-and-ship](.agents/skills/verify-and-ship/SKILL.md) for check selection, build and release steps. Significant app changes need tests, typecheck, lint and applicable build or browser checks. For docs and agent or CI configuration, validate the changed contracts and examples. Use [performance-investigation](.agents/skills/performance-investigation/SKILL.md) for profiling and optimization.

## Protect the fork

- Keep developer configuration separate from the app's AI in `src/agent/` and the upstream user and plugin-author packages in `skills/`. Preserve the import boundaries in `eslint.config.mjs`.
- Keep private notes, credentials and real learner data out of prompts, tests, logs and commits. Use isolated scratch data. Preserve desktop startup without server requests on unpaired installs.
- Mark fork changes to upstream files with `FORK (topic)` where syntax permits. Maintain [the upstream edit list](docs/fork/upstream.md) and the relevant fork docs. Leave golden fixtures intact. Regenerate plugin API docs from source.

## Finish locally

The lead reviews the final diff, runs `git diff --check`, stages only verified task changes, inspects the staged diff and commits them locally unless the user directs otherwise. Preserve unrelated staged changes. Report the branch, commit, checks, limitations and any useful device checks. Keep incomplete work clearly identified.

**Get explicit owner approval for each push, PR, remote workflow run or deployment.** Plan approval covers local work only. A push to `claude/pensive-goldberg-7dty2m` can deploy the live server (`:dev`). A push to `side-tutor` can publish Windows auto-updates and `:latest`. Follow [the release guide](docs/fork/releases.md) before shipping.
