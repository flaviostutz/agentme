---
name: agentme-ref-rulesaga-adr-policy-102-evaluation
description: Evaluation of a stateful rules session - recompute to convergence, task reconciliation, goals, completion, late events and timers. Use when designing the evaluation loop or changing rules while sessions are open.
apply-to: Stateful rules engine evaluation
valid-from: 2026-12-29
---

# agentme-ref-rulesaga-adr-policy-102: Evaluation

## Context and Problem Statement

Inputs are corrected while sessions are open. Conclusions drawn from old data must not survive.

How is a session evaluated and finished?

## Decision Outcome

**On every change, rebuild all rule outputs from base facts until stable, then reconcile tasks.**

### Details

#### 01-recompute-must-start-from-base-facts

Each evaluation MUST discard earlier rule outputs, iterate until outputs stop changing, and reconcile wanted tasks with existing instances. Incremental retraction is forbidden.

The rules module answers one evaluation: wanted tasks are part of its result as `task.*` facts and are not read in its
next round. The runtime MUST create and retire its task records from them and evaluate again, until the records stop
changing. It MUST check conclusions only on the settled result.

Data is given when the ruleset is created, not with the facts of an evaluation, which MUST refuse it. Rules and data MUST
be loaded once and reused by later evaluations, which MUST NOT see each other's facts. The result holds every fact except
data, the `sources` of rule outputs, what was added, updated and removed, and the number of rounds.

#### 02-failed-evaluation-must-hold-new-work

A rule error, a malformed output, a conflict between values or exceeding the pass limit MUST keep the previous rule outputs and tasks, and raise an `issue`. Incoming events MUST still be recorded. No new request MUST be sent until evaluation works again; status queries, cancels and compensations MUST continue. Evaluation MUST be retried on a schedule, because a passing fault brings no event. When a whole processing pass fails, the events MUST be kept, the session MUST show an `issue` and the pass MUST be retried. An event that cannot be recorded MUST be set aside with its content as an `issue`, and its id MUST NOT count as received. A fault elsewhere in the engine MUST NOT drop events.

#### 03-order-must-be-converge-save-dispatch

State MUST be saved before any command is dispatched. Lifecycle listeners MUST be idempotent and MUST NOT change facts except by sending events.

#### 04-unwanted-tasks-must-retire-immediately

A task no rule wants, or whose key values changed, MUST be retired at once, even while an upstream reply is being refreshed. Rules therefore MUST guard negations per [agentme-ref-rulesaga-edr-policy-101](../../edrs/application/101-rego-rules.md).

A wanted `task.system.*` task is not a task instance and does not retire: see
[agentme-ref-rulesaga-edr-policy-103](../../edrs/application/103-system-tasks.md).

#### 05-goals-must-seal-the-session

Each goal MUST declare the task types it keeps. When a goal is reached, the engine MUST retire every other live task, so it is cancelled or compensated, and seal the session. A sealed session MUST NOT create tasks from later inputs or rules; late external events are still processed, and a changed input raises an `issue` until an explicit reopen. Rules are not evaluated in a sealed session: `derived`, `alarm`, `timer` and `goal` facts stay as they were when the goal was reached, so they explain the outcome and MUST NOT be read as the current situation; `derived`, `alarm` and `timer` facts carry `source.as_of` with the goal reached. What happens afterwards is in `lifecycle` and `issue`. A session MUST end with exactly one goal. Every goal MUST declare a distinct integer `priority`; when several hold in
the same pass, the lowest number wins, and the winner records the others in `overrode`. Priority does not reopen a
session: a goal reached in an earlier pass stays. Further aspects of an outcome, such as free postage, MUST be
attributes of the goal fact and not additional goals.

#### 06-completion-requires-nothing-open

A session MUST complete only when sealed, with no pending task, lifecycle or issue item and all late event windows closed. Every mutating task type MUST state its late event window (`late_window`, 0 allowed). An event that arrives while the session is completing MUST be processed first and MAY keep it open. A completed session MUST NOT be opened again. An effect or a failure reported after completion, unless the session already recorded it, MUST be kept as an open `issue` in a separate session `<id>.late`, where a person decides; nothing is requested, cancelled or compensated for it. Other later events MUST be rejected and alerted.

#### 07-a-session-must-stay-on-one-version

The engine migrates nothing. A session MUST be served for its whole life by the build it started on: the same rules, catalog, data models, data files of the application and library code. Data the application fetches
may change under it and MUST only move to newer versions, per
[agentme-ref-rulesaga-edr-policy-301](../../edrs/platform/301-runtime.md) rule `11`. Only connector code may be replaced under it, per
[agentme-ref-rulesaga-edr-policy-302](../../edrs/platform/302-releases.md), which says how versions are deployed, fixed and retired.

#### 08-timers-must-be-facts

Rules MUST express a deadline as a `timer` output with a duration and a start key. The runtime MUST record when it fired, keep the start time while the start key is unchanged and fire at once when the duration already passed.

#### 09-there-must-be-no-clock-in-rules

No fact holds the current time. A date a rule compares with MUST come in as a business input, or as data. Only timers
MAY make something happen because time passed; the time of an evaluation is used for them alone. While a session is
paused, the runtime MUST evaluate with the time it was paused.

#### 10-workers-must-check-rules-at-startup

A versioned worker MUST run the static checks of lint on rules, catalog, data and connectors before it takes work, and MUST
refuse to start on an error, also when its data cannot be loaded. Scenarios are not run there. Its image needs the `opa` binary.

#### 11-one-configured-engine-must-run-the-rules

The engine that runs the rules MUST be one of `regorus` (the default, package `acceldata-regorus`), `opa` or `regopy`,
given as configuration to the ruleset that the `rules:eval` activity is built from, and to `build`, `lint` and
`scenarios`. Another engine than the default SHOULD be used only to test or compare. An evaluation MUST NOT move to
another engine, on any failure or size: what the configured engine cannot do is a failed evaluation of rule `02`.
The engine is part of the build, so a worker configured with another one MUST refuse the manifest. The same time and
memory limits apply to every engine. Lint MUST refuse rules that call a built-in the configured engine lacks.
Functions of the library, per [agentme-ref-rulesaga-edr-policy-101](../../edrs/application/101-rego-rules.md) rule
`15`, run on `regorus` only: other engines MUST refuse rules that call them.

## References

- [agentme-ref-rulesaga-adr-policy-101](101-task-saga.md) - Task saga
