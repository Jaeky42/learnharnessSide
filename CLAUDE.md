# LearnHarness Side Tutor in Claude Code

@AGENTS.md

Follow [the shared selection rules](docs/fork/review-policy.md#choose-workers-and-models). Prefer eligible Gemini workers through a host that supports cross-provider delegation. Pass explicit `model` and `effort` values on every native Agent call. If either control is unavailable, follow the [delegation fallback](docs/fork/review-policy.md#apply-the-choices-on-this-host).

For native delegation, use the Agent tool with the matching project role in `.claude/agents/`. The scout is named `Explore`. Pass the bounded brief from `docs/fork/review-policy.md` directly to the worker. Include the relevant diff for reviewers without shell access. If a named role is unavailable, give an available subagent the same duties and restrictions.
