---
name: agentme-ref-stateful-rules-engine-adr-policy-102-evaluation
description: Evaluation of a stateful rules session - recompute to convergence, task reconciliation, goals, timers and rule set change. Use when designing the evaluation loop or changing rules while sessions are open.
apply-to: Stateful rules engine evaluation
valid-from: 2026-12-29
---

# agentme-ref-stateful-rules-engine-adr-policy-102: Evaluation

## Context and Problem Statement

Inputs are corrected while sessions are open. Conclusions drawn from old data must not survive.

How is a session evaluated and finished?

## Decision Outcome

**On every change, rebuild all rule outputs from base facts until stable, then reconcile tasks.**

### Details

#### 01-recompute-must-start-from-base-facts

Each evaluation MUST discard earlier rule outputs, iterate until outputs stop changing, and reconcile wanted tasks with existing instances. Incremental retraction is forbidden.

#### 02-failed-evaluation-must-hold-new-work

A rule error, a malformed output, a conflict between values or exceeding the pass limit MUST keep the previous rule outputs and tasks, and raise an `issue`. Incoming events MUST still be recorded. No new request MUST be sent until evaluation works again; status queries, cancels and compensations MUST continue. Evaluation MUST be retried on a schedule, because a passing fault brings no event. When a whole processing pass fails, the events MUST be kept, the session MUST show an `issue` and the pass MUST be retried. An event that cannot be recorded MUST be set aside with its content as an `issue`, and its id MUST NOT count as received. A fault elsewhere in the engine MUST NOT drop events.

#### 03-order-must-be-converge-save-dispatch

State MUST be saved before any command is dispatched. Lifecycle listeners MUST be idempotent and MUST NOT change facts except by sending events.

#### 04-unwanted-tasks-must-retire-immediately

A task no rule wants, or whose key values changed, MUST be retired at once, even while an upstream reply is being refreshed. Rules therefore MUST guard negations per [agentme-ref-stateful-rules-engine-edr-policy-101](../../edrs/application/101-rego-rules.md).

#### 05-goals-must-seal-the-session

Each goal MUST declare the task types it keeps. When a goal is reached, the engine MUST retire every other live task, so it is cancelled or compensated, and seal the session. A sealed session MUST NOT create tasks from later inputs or rules; late external events are still processed, and a changed input raises an `issue` until an explicit reopen. Rules are not evaluated in a sealed session: `derived`, `alarm`, `timer` and `goal` facts stay as they were when the goal was reached, so they explain the outcome and MUST NOT be read as the current situation; `derived`, `alarm` and `timer` facts carry `source.as_of` with the goal reached. What happens afterwards is in `lifecycle` and `issue`. A session MUST end with exactly one goal. Every goal MUST declare a distinct integer `priority`; when several hold in
the same pass, the lowest number wins, and the winner records the others in `overrode`. Priority does not reopen a
session: a goal reached in an earlier pass stays. Further aspects of an outcome, such as free postage, MUST be
attributes of the goal fact and not additional goals.

#### 06-completion-requires-nothing-open

A session MUST complete only when sealed, with no pending task, lifecycle or issue item and all late event windows closed. An event that arrives while the session is completing MUST be processed first and MAY keep it open. An effect or a failure reported after completion MUST open the session again from its last state, so it is undone, kept or reported like any other. If that state is gone, the event MUST be kept as an open `issue`. Other later events MUST be rejected and alerted.

#### 07-a-session-must-stay-on-one-release

The engine does not handle change: it records no version, migrates nothing and does not compare a session with the
code that reads it. A session MUST therefore be served for its whole life, late events and reopening included, by
the same rules, catalog, connectors and library. A release MUST NOT take over the sessions of another one, for
example by giving each release its own task queue. Services that read or act on a session, such as the operations
API and webhooks, MUST use a catalog and connectors that match it.

#### 08-timers-must-be-facts

Rules MUST express a deadline as a `timer` output with a duration and a start key. The runtime MUST record when it fired, keep the start time while the start key is unchanged and fire at once when the duration already passed.

## References

- [agentme-ref-stateful-rules-engine-adr-policy-101](101-task-saga.md) - Task saga
