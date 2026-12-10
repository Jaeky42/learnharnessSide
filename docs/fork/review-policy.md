# Option B: Selective-review policy (Antigravity / Gemini & legacy Claude Code)

**Operating mode:** The lead agent plans, interviews for design decisions, orchestrates subagents, integrates results, and selectively reviews. Implementation and routine verification are delegated. In Google Antigravity, `GEMINI.md` (with `.agents/agents/`, `.agents/rules/`, and `.agents/skills/`) is the primary executable policy; `CLAUDE.md` (with `.claude/`) remains alongside it for legacy Claude Code compatibility. This file is the operator reference.

## Lead selective-review decision rule (Option B)

Perform a **focused lead source/diff review** when at least one condition holds:

1. **Architecture moved:** The approved API contracts, data model, subsystem boundaries, dependency model, deployment stack, or integration design changed during implementation.
2. **Cross-module integration risk:** Multiple subagents changed interacting components and automated tests do not adequately establish the end-to-end interface or failure behavior.
3. **Material unresolved finding:** An independent verifier or reviewer found a critical defect, or reports conflict on correctness and the remaining uncertainty cannot be settled by a narrow test.
4. **High-consequence judgment:** Security/auth boundaries, multi-account container/network isolation, Cloud Sync protocol/lease invariants, destructive data migrations, or irreversible operational flows need lead-architect sign-off beyond isolated code review.
5. **Meaningful milestone:** At each major milestone, the lead agent performs a **short integration assessment** of architecture and verification evidence, reading underlying diff sections only when triggers 1–4 apply or test coverage is insufficient.

Do **not** run a lead source review for a routine patch solely because it finished, and do not routinely re-read the entire patch after passing independent reviews.

## Cheap-first review ladder

- **Gate 0 — Implementer (`pro`):** Exact test commands and results, acceptance-criteria checklist, changed-file summary.
- **Gate 1 — Automation:** Focused unit/integration tests, `npm run typecheck`, `npm run lint`, and standalone/gateway builds as relevant. Mechanical failures return directly to the responsible implementer.
- **Gate 2 — Independent `test-verifier` (`pro` in Antigravity; Sonnet medium in legacy Claude):** For material feature or bugfix changes, independently inspect the diff against requirements, run relevant tests, and report reproducible findings; skip only for trivial proven edits.
- **Gate 3 — Independent `deep-reviewer` (`pro` in Antigravity; Opus high in legacy Claude):** Read-only senior audit for difficult logic, security/auth, multi-account isolation, Cloud Sync protocol/leases, data integrity, and complex cross-component interfaces.
- **Gate 4 — Lead selective review (active lead Gemini model in Antigravity; Fable high in legacy Claude):** Only when the Option B decision rule above triggers; focus on architecture and material risks rather than style.

Gate 3 and Gate 4 are not mandatory for every routine change. For a high-consequence architectural change, both an independent `deep-reviewer` code audit and the lead agent's architectural sign-off may be appropriate for **different questions**.

## Lead reviewer input contract

Before the lead agent conducts a direct source review, assemble a compact evidence package:

- Approved plan and explicit acceptance criteria (links/paths preferred)
- Changed file list and narrow relevant diff sections
- Interfaces or contracts changed and why
- Tests actually executed and exact outcomes
- Independent verifier/reviewer findings by severity, with evidence
- 1–3 precise architectural or risk questions that only the lead needs to settle

Avoid dumping full logs, unrestricted repository sweeps, or whole-repo diffs unless required to resolve a specific defect. Verify critical claims against actual source/diffs rather than relying solely on worker prose summaries.

**Review result:** `APPROVED`, `CHANGES REQUIRED`, or `INCONCLUSIVE`, with a concise rationale and bounded next steps. After remediation, verify the fix with tests; run a second lead source review **only** if remediation introduces new architectural risk or leaves a critical finding unresolved.

## Concurrency, Gemini tier routing, and limits

- **Concurrency:** Up to **5 concurrent subagents** (defaulting to 2–3 active implementers plus a focused scout or verifier when workstreams are genuinely independent). No overlapping file edits across parallel writers, and max spawn depth is 1 (subagents never spawn subagents).
- **Antigravity Gemini model routing (owner decision):**
  - **`flash`:** Read-only scouting (`.agents/agents/explore.md` and built-in `research`) and live UI checks (built-in `browser`).
  - **`pro`:** All code implementation, verification, deep review, and performance analysis (`routine-implementer`, `complex-implementer`, `test-verifier`, `deep-reviewer`, `performance-analyst`).
- **Sequencing:** Review gates run after the relevant implementation exists; never spawn reviewers before code is written. Stop automatic retries and replan after **two** unsuccessful repair cycles.

## Definition of done

Work is complete when approved deliverables exist, relevant tests/typecheck/lint/builds have been **executed** with exact results recorded, material independent review findings have been resolved or explicitly disclosed, and the lead's milestone assessment has passed. Report the subagent roles/models used, verification proof, remaining risks, and anything requiring physical device or live VPS confirmation.
