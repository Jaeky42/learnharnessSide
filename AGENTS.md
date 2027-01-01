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
| Clear, low-risk work with an established outcome | Proceed directly through verification and local commit. The lead can handle small fixes. |
| An unresolved material choice | Ask one question at a time using the host's question tool or chat. Give a recommendation and tradeoffs. Pause affected work until answered. |
| Larger or risky change | Present scope, intended behavior, affected interfaces, risks and acceptance checks together. Get plan approval once **before edits**. |

**Ask once per decision.** A direct request counts as approval for the action it names. Check the conversation for decisions already made. Once the owner approves a plan, carry it through implementation, tests, fixes, review and local commit without asking at each step. Give progress updates while working. A design preference alone doesn't approve a larger plan.

Resolve routine details from project conventions. Ask only when new information changes the scope or risk, or a material decision remains open about behavior, UX, wording, public contracts, data, privacy or operations. Explain what changed and what needs deciding. Keep working on unaffected parts.

## Coordinate and verify

- **The lead must explicitly choose and pass both a model and a reasoning effort for every subagent launch**, including retries and replacements. Specify both even when they match the lead. Never rely on inheritance or defaults. If the host cannot set both, use the [delegation fallback](docs/fork/review-policy.md#apply-the-choices-on-this-host).
- Honor explicit user choices and keep the selected lead. Choose the worker count and roles by task. **Use GPT-6.3 Astra (`gpt-6.3-astra`) at `xhigh` for [important reviews](docs/fork/review-policy.md#important-reviews)**, including substantive verification and rechecks, regardless of role. If unavailable, report the outstanding review without substituting another model.
- For other assignments, prefer Gemini workers, including via cross-provider delegation in T3 Code. **Never use Gemini Carbon or Hydrogen**, even as a fallback. Use another available model when it fits better or eligible Gemini models are unavailable.
- Work solo on simple fixes. For substantive changes, **delegate implementation** and **assign a separate agent to verify the integrated change**. Add independent specialist review for high-risk work.
- Scale to the independent work available. The repo sets no worker cap. Respect host limits and quotas, queue excess work and reassess as results arrive. Give each writer exclusive files, agreed interfaces, acceptance criteria and checks. The lead resolves conflicts and checks the combined diff.
- **Workers** stay within the brief. Return results and blockers to the lead. Never delegate further, stage, commit, push, open PRs or deploy. Reviewers and verifiers leave source files untouched. Escalate material decisions to the lead.
- After `npm ci`, run `npm run plugins:setup`. Use [verify-and-ship](.agents/skills/verify-and-ship/SKILL.md) for check selection, build and release steps. Significant app changes need tests, typecheck, lint and applicable build or browser checks. For docs and agent or CI configuration, validate the changed contracts and examples. Use [performance-investigation](.agents/skills/performance-investigation/SKILL.md) for profiling and optimization.

## Protect the fork

- Keep developer configuration separate from the app's AI in `src/agent/` and the upstream user and plugin-author packages in `skills/`. Preserve the import boundaries in `eslint.config.mjs`.
- Keep private notes, credentials and real learner data out of prompts, tests, logs and commits. Use isolated scratch data. Preserve desktop startup without server requests on unpaired installs.
- Mark fork changes to upstream files with `FORK (topic)` where syntax permits. Maintain [the upstream edit list](docs/fork/upstream.md) and the relevant fork docs. Leave golden fixtures intact. Regenerate plugin API docs from source.

## Finish locally

The lead reviews the final diff, runs `git diff --check`, stages only verified task changes, inspects the staged diff and commits them locally unless the user directs otherwise. Preserve unrelated staged changes. Report the branch, commit, checks, limitations and any useful device checks. Keep incomplete work clearly identified.

**Stay local unless the owner asks to ship.** A plan alone covers local work. One request to “push it to both branches” authorizes the verified commit on `claude/pensive-goldberg-7dty2m` (live server, `:dev`) and `side-tutor` (Windows auto-update and `:latest`). The lead reports the commit and targets, then follows [the release guide](docs/fork/releases.md) through publication, deployment and verification. Honor any narrower scope.

For a transient failure, **retry just the failed jobs once without asking again** after confirming the same branch tip, no conflicting run and no duplicate publication. If only the GitHub connection to the live host failed, the same release approval covers completing that exact deployment with the existing server script under the release guide's safeguards. Verify the running version and report any failed checks.

Ask before going beyond the request, including a different commit or target, a new PR or workflow dispatch, a separate deployment, or changes to production access, configuration or data. Workers never ship.
