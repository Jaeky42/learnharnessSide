# LearnHarness Side Tutor in Gemini

Read and follow the repository’s `AGENTS.md` before starting. In Antigravity, use matching `.agents/rules/` files for domain guidance.

Follow [the shared selection rules](docs/fork/review-policy.md#choose-workers-and-models). Pass an explicit eligible model and reasoning effort for every worker. If the host only offers inheritance, automatic routing or a tier without effort control, follow the [delegation fallback](docs/fork/review-policy.md#apply-the-choices-on-this-host).

For native delegation, select the matching worker in `.agents/agents/`. Pass the bounded brief from `docs/fork/review-policy.md` and include the relevant diff for reviewers without shell access. If a named role is unavailable, give an available subagent the same duties and restrictions.
