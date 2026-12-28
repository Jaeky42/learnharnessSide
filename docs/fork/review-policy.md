# Delegation and review

[AGENTS.md](../../AGENTS.md) sets the decision, approval and commit rules for all three tools. This guide covers the handoff from a lead to workers and back. Read the relevant [topic guide](README.md) alongside the change.

## Choose the checks by impact

| Example | Who works on it | Evidence before the lead commits |
| --- | --- | --- |
| Fix a broken documentation link or a small defect with a clear expected result | Lead or one implementer | Inspect the diff and check the link or reproduce the fix with a targeted test. |
| Add an option to the lesson screen | Lead plans, workers implement, a different agent verifies | Check the combined behavior against the approved plan. Include desktop and phone coverage for affected layouts. |
| Change release triggers, account isolation, private notes access, sync leases, storage formats or concurrent writes | Lead plans, workers implement, independent verifier and specialist review the result | Test both success and failure cases. The specialist traces the risky boundary. The lead checks the contract, recovery path and evidence. |

Choose by consequences even for short patches. A change to a release filter deserves review of both missed releases and accidental publication. Use the [verification skill](../../.agents/skills/verify-and-ship/SKILL.md) for commands and environment caveats.

## Choose workers and models

The lead makes these choices for each task without asking the owner to size the team. An explicit user choice of provider, model, effort, budget or number of workers takes priority. Keep the user's selected lead in charge.

**Size the team by independence.** Identify the outcomes that can be worked on separately. Use as many workers as have useful, distinct assignments, including multiple workers with the same role or model. A difficult change to one shared interface may need one strong implementer. A broad migration can split across many independent modules once the interface is agreed. Queue work that exceeds host capacity or shares files, data or services. Start verification on the integrated result.

### Important reviews

Select **GPT-6.3 Astra (`gpt-6.3-astra`) at `xhigh`** for the following assignments, including retries, replacements and rechecks of material fixes. The responsibility determines the model, regardless of the worker's title.

- Every `deep-reviewer` assignment.
- Independent verification of substantive changes, including the `test-verifier` deciding whether an integrated change meets its acceptance criteria.
- Reviews of consequential plans, architecture, code, PRs and release readiness. Examples include account isolation, privacy, sync, data integrity, migrations and deployment changes.

A worker running a known test and reporting its output can use a lighter model. If the same brief includes an important review decision, use Astra at `xhigh` for the whole assignment. Keep the verifier independent of the implementer and the specialist review separate where required.

### Other assignments

Prefer Gemini from the host's live catalog. Exclude Carbon (`gemini-4-carbon`), Hydrogen (`gemini-4-hydrogen`) and all variants of both from assignments, retries and fallbacks. Use these starting points for work outside important reviews.

| Assignment | Suggested starting point |
| --- | --- |
| Locate a symbol, check a link or run a known test | Gemini Helium at low effort |
| Implement a bounded change or check a routine result | Helium at medium effort |
| Diagnose an intermittent failure or implement a complex change | Gemini Neon at high effort |
| Work through a persistent implementation problem | Increase reasoning effort where supported, such as Neon at `xhigh` |

Adjust the mix as evidence changes. Narrow a stalled assignment or increase reasoning effort when the problem needs deeper analysis. Add workers when independent work opens up. Reduce parallelism when contention, quotas or duplicated effort slow progress. A stronger model can handle several dependent steps in sequence.

### Apply the choices on this host

Before each launch, select a specific model and a reasoning effort that model supports. Pass both as launch arguments for every worker, including scouts, reviewers, parallel workers, retries and replacements. Even when reusing the same pair, supply both values again. Never omit a value, use `inherit`, `auto` or `default`, or rely on a role preset or text in the brief to set either value.

- **T3 Code.** Check `orchestrator_capabilities` for enabled providers, models and supported options. For `delegate_task`, set `target.providerInstanceId`, `target.model` and the provider's effort field in `target.options`. Use this Codex target for important reviews.

  ```json
  {"providerInstanceId":"codex","model":"gpt-6.3-astra","options":{"reasoningEffort":"xhigh"}}
  ```

  A focused edit could use this Antigravity target.

  ```json
  {"providerInstanceId":"antigravity","model":"gemini-helium","options":{"thought_level":"medium"}}
  ```

- **Native delegation.** Pass both controls on the spawn call, such as `model` and `reasoning_effort` for Codex or `model` and `effort` for Claude. Use a launch mode that accepts both. Supply the brief directly when the worker starts without conversation history.
- **Fallback.** For important reviews, try another supported route to the same Astra model and effort. If unavailable or the host reports a mismatch, leave that review outstanding and explain why. Continue independent work that can proceed. For other assignments, try another eligible model or host within the user's constraints, explicitly setting both values. If none qualifies, work locally and report any missing independent checks.
- **Verification.** Compare the reported model and effort with the request when the host exposes them. Flag mismatches and distinguish requested settings from confirmed ones in the handoff.

## Assign a worker

Project roles live in `.codex/agents/`, `.claude/agents/` and `.agents/agents/` (Antigravity). Each role defines responsibilities and tool boundaries. The lead selects the model separately.

| Role | Assignment |
| --- | --- |
| `explore` (`Explore` in Claude Code) | Answer a bounded question from code, tests and documented decisions. Read only. |
| `routine-implementer` | Implement a well-specified change and its regression checks. |
| `complex-implementer` | Own a change across interfaces or platforms and exercise its failure paths. |
| `performance-analyst` | Measure a defined workload with [the performance skill](../../.agents/skills/performance-investigation/SKILL.md). Leave source untouched. |
| `test-verifier` | Run independent checks against the integrated work and report unmet criteria. |
| `deep-reviewer` | Inspect the diff and affected contracts for high-consequence failures. Read only. |

If a role isn't exposed, give an explicitly configured subagent its brief and restrictions directly. Never count an implementer's own checks as independent verification.

### What to send

Give each worker enough context to work without the conversation history. Include the goal, role, allowed files, dependencies, agreed behavior, exclusions, relevant docs, acceptance checks and expected evidence. Pass the actual patch or an accessible commit to a reviewer who can't inspect the working tree. Include new files and changes made during integration.

For example, a verifier checking release filters can work from this brief.

> Read both release workflows and their tests. Verify that a push changing only coding instructions skips publishing, while a push that also edits the teacher still runs. Check the server branch, the Windows branch and manual runs separately. Report the commands and any uncovered paths. Leave the checkout unchanged and run no remote jobs.

Give each writer exclusive files. Assign one owner for shared tests, generated files and lockfiles. Return unresolved choices to the lead before changing scope.

## Integrate, verify and repair

1. **Implementers** report what changed, the exact commands run and their outcomes, and anything blocked or untested. Use paths and symbols instead of pasting full logs.
2. **Lead** inspects the combined diff including new files. Check interfaces and run the applicable automation before requesting independent verification. Resolve test failures with the owning writer.
3. **Verifier** checks the final behavior against the request and acceptance criteria. Report pass, failure or inconclusive for each material criterion with evidence. **Specialist** reports actionable findings in severity order with location, failure scenario and supporting evidence. Separate observed defects from hypotheses.
4. **Lead** checks important claims against the source and test output. Resolve disagreement with a focused reproduction. After a repair, rerun affected checks and have the independent reviewer confirm material fixes. After two unsuccessful repairs of the same issue, revisit the cause and plan. Ask the owner only if a material decision changes.
5. **Lead** compares the reviewed changes with the staged diff before committing. Report unresolved findings, missing verification and device-only checks honestly. Only record a release after it actually ships.
