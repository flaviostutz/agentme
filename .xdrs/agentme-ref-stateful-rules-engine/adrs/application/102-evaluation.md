---
name: agentme-ref-stateful-rules-engine-adr-policy-102-evaluation
description: Evaluation of a stateful rules session - recompute to convergence, task reconciliation, goals, timers and rule set change. Use when designing the evaluation loop or changing rules while sessions are open.
apply-to: Stateful rules engine evaluation and rule deployment
valid-from: 2026-12-29
---

# agentme-ref-stateful-rules-engine-adr-policy-102: Evaluation and rule change

## Context and Problem Statement

Inputs are corrected and rules change while sessions are open. Conclusions drawn from old data or old rules must not survive.

How is a session evaluated, finished and moved to new rules?

## Decision Outcome

**On every change, rebuild all rule outputs from base facts until stable, then reconcile tasks.**

### Details

#### 01-recompute-must-start-from-base-facts

Each evaluation MUST discard earlier rule outputs, iterate until outputs stop changing, and reconcile wanted tasks with existing instances. Incremental retraction is forbidden.

#### 02-failed-evaluation-must-hold-new-work

A rule error, a malformed output, a conflict between values or exceeding the pass limit MUST keep the previous rule outputs and tasks, and raise an `issue`. Incoming events MUST still be recorded. No new request MUST be sent until evaluation works again; status queries, cancels and compensations MUST continue. Evaluation MUST be retried on a schedule, because a fixed deployment brings no event. When a whole processing pass fails, the events MUST be kept, the session MUST show an `issue` and the pass MUST be retried. An event that cannot be recorded MUST be set aside with its content as an `issue`, and its id MUST NOT count as received. A fault elsewhere in the engine MUST NOT drop events.

#### 03-order-must-be-converge-save-dispatch

State MUST be saved before any command is dispatched. Lifecycle listeners MUST be idempotent and MUST NOT change facts except by sending events.

#### 04-unwanted-tasks-must-retire-immediately

A task no rule wants, or whose key values changed, MUST be retired at once, even while an upstream reply is being refreshed. Rules therefore MUST guard negations per [agentme-ref-stateful-rules-engine-edr-policy-101](../../edrs/application/101-rego-rules.md).

#### 05-goals-must-seal-the-session

Each goal MUST declare the task types it keeps. When a goal is reached, the engine MUST retire every other live task, so it is cancelled or compensated, and seal the session. A sealed session MUST NOT create tasks from later inputs or rules; late external events are still processed, and a changed input raises an `issue` until an explicit reopen. A session MUST end with exactly one goal. Every goal MUST declare a distinct integer `priority`; when several hold in
the same pass, the lowest number wins, and the winner records the others in `overrode`. Priority does not reopen a
session: a goal reached in an earlier pass stays. Further aspects of an outcome, such as free postage, MUST be
attributes of the goal fact and not additional goals.

#### 06-completion-requires-nothing-open

A session MUST complete only when sealed, with no pending task, lifecycle or issue item and all late event windows closed. An event that arrives while the session is completing MUST be processed first and MAY keep it open. An effect or a failure reported after completion MUST open the session again from its last state, so it is undone, kept or reported like any other. If that state is gone, the event MUST be kept as an open `issue`. Other later events MUST be rejected and alerted.

#### 07-sessions-must-record-the-rule-version

Each session MUST record the ruleset version and hash that produced its outputs. A deployment that changes rules MUST increase the version. A session MUST move to the deployed rules at its next event and MUST NOT move to an older version. A worker with an older version, or with other rules under the same version, MUST hold new work and raise an `issue`.

#### 08-risky-rule-changes-must-be-reviewed

A rule change that can retire mutating tasks MUST be previewed against open sessions before deployment, reporting the cancels, undos, requests and goals it would cause, and task types whose undo is costly SHOULD declare compensation `approval`. The preview SHOULD also forecast what later replies would cause, with every party agreeing and with every party refusing. Projects that need idle sessions moved at once, or a controlled rollout, SHOULD add a throttled sweep with a brake; the reference library provides only the preview.

#### 09-timers-must-be-facts

Rules MUST express a deadline as a `timer` output with a duration and a start key. The runtime MUST record when it fired, keep the start time while the start key is unchanged and fire at once when the duration already passed.

## References

- [agentme-ref-stateful-rules-engine-adr-policy-101](101-task-saga.md) - Task saga
