---
name: performance-investigation
description: Diagnose, benchmark or optimize LearnHarness performance, including long lessons, Cloud Sync polling, store I/O and desktop or server memory.
---

# Investigate LearnHarness performance

Use [AGENTS.md](../../../AGENTS.md) for decisions and delegation. Start with the [previous findings and owner decisions](../../../docs/fork/performance.md) and [measurement notes](../../../docs/fork/development.md#performance-measurements). The owner wants long-session optimizations to preserve visible behavior unless they explicitly change that constraint.

## Establish a baseline

- Identify the target device, runtime, workload and symptom. Opening a lesson, scrolling a settled lesson and reconnecting after idle need different measurements. Resolve any material ambiguity before choosing a benchmark.
- Record the revision, production build, fixture size, device or emulator, throttling, sync state, commands, repetitions and metric with units. Keep application code unchanged during diagnosis. Give a performance analyst a bounded question when delegating.
- Use a fresh temporary directory outside the repo for `LH_DATA_DIR` and a separate scratch `LH_AUTH_FILE`. Generate synthetic sessions from a copy of `tests/fixtures/golden-data/`. Give repeated messages unique IDs and every dispatch card a matching job record. Missing jobs leave spinners running and distort CPU and scroll measurements.

## Isolate the cause

Measure startup from open. For steady-state measurements, wait for layout to settle, typically about a minute for a long lesson. Compare equivalent runs with one variable changed. For a periodic freeze, correlate long tasks with sync responses and compare a control with unchanged sync state.

Rank findings by likely impact, confidence, effort and regression risk. Give each finding a path or symbol, reproduction steps, observed numbers and limitations. Keep unmeasured hypotheses separate. An audit ends with findings and recommendations.

## Verify a requested fix

For implementation work, follow the shared approval rules before editing. Rebuild and repeat the baseline under the same conditions. Report before and after values, variation and regressions, including unchanged or worse results. Identify emulated results and any device checks still needed. If the workload cannot be reproduced, state what remains unmeasured.

Use [verify-and-ship](../verify-and-ship/SKILL.md) for regression checks and the [review policy](../../../docs/fork/review-policy.md) for independent verification. Exercise behavior the change could affect, such as Find and citation jumps into off-screen messages, touch scrolling or session ownership after reconnect.
