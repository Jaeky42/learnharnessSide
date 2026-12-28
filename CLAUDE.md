# LearnHarness Side Tutor in Claude Code

@AGENTS.md

When delegating as lead, use the Agent tool with the matching project role in `.claude/agents/`. The scout is named `Explore`. Use the role’s configured model and effort unless the user requests a different setting.

Pass the bounded brief from `docs/fork/review-policy.md` directly to the worker. Include the relevant diff for reviewers without shell access. If a named role is unavailable, give an available subagent the same duties and restrictions.
