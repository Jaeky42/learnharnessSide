# LearnHarness Side Tutor in Claude Code

@AGENTS.md

Follow [the shared selection rules](docs/fork/review-policy.md#choose-workers-and-models). Route [important reviews](docs/fork/review-policy.md#important-reviews) to Codex with GPT-6.3 Astra at `xhigh`. Prefer eligible Gemini workers for other tasks. Pass explicit `model` and `effort` values on every native Agent call. If a required model or control is unavailable, follow the [delegation fallback](docs/fork/review-policy.md#apply-the-choices-on-this-host).

For native delegation, use the Agent tool with the matching project role in `.claude/agents/`. The scout is named `Explore`. Pass the bounded brief from `docs/fork/review-policy.md` directly to the worker. Include the relevant diff for reviewers without shell access. If a named role is unavailable, give an available subagent the same duties and restrictions.
