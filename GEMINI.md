# LearnHarness Side Tutor in Gemini

Read and follow the repository’s `AGENTS.md` before starting. In Antigravity, use matching `.agents/rules/` files for domain guidance.

Follow [the shared selection rules](docs/fork/review-policy.md#choose-workers-and-models). Route [important reviews](docs/fork/review-policy.md#important-reviews) to Codex with GPT-6.3 Astra at `xhigh`. Pass an explicit eligible model and reasoning effort for every worker. If a required model or control is unavailable, follow the [delegation fallback](docs/fork/review-policy.md#apply-the-choices-on-this-host).

For native delegation, select the matching worker in `.agents/agents/`. Pass the bounded brief from `docs/fork/review-policy.md` and include the relevant diff for reviewers without shell access. If a named role is unavailable, give an available subagent the same duties and restrictions.
