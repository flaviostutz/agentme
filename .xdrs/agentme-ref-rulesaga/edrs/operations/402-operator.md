---
name: agentme-ref-rulesaga-edr-policy-402-operator
description: Operations API of a stateful rules engine - searching sessions, state and history, pause, retry, undo after a goal, bulk actions, stops of a provider with gradual release, and system health. Use when building or using an operations tool.
apply-to: Operations tools and APIs of stateful rules engines
valid-from: 2026-12-30
---

# agentme-ref-rulesaga-edr-policy-402: Operator actions and operations API

## Context and Problem Statement

During an incident people need to find the affected cases, see what happened, and hold or resume work without losing or repeating an effect.

What may an operations API do, and which guarantees must hold?

## Decision Outcome

**One library facade and one HTTP router over it; every action is an event of the session, and no control mechanism may block normal work when it fails.**

### Details

#### 01-sessions-must-be-searchable-by-labels

The workflow MUST write labels (status, issues, waited tasks and inputs, held calls, failing tasks, claim, tags and rule tags) as a search attribute. `status:issue` MUST mark every session with an issue. Labels MUST be a function of the state, MUST fit the server's size limit with the operational ones first, and MUST hold no character that could change a query. Reports over many sessions MUST come from these labels, not from reading each session. A worker MUST NOT start when the search attributes cannot be registered or verified. Tags MUST be declared per aggregate from an input, or given by the caller or an operator; a given tag MUST NOT replace a declared one.

Tags come from an input declared per aggregate, from a caller or operator, or from rules: a rule wants `task.system.tag`
with `params: {"tag": "<subject>:<name>"}`, and the tag is a label while it is wanted, and stays when a goal is reached.
Rule tags are written as they are, so one MAY equal a system label. No tag may hold personal data: labels are stored
readable in Temporal.

#### 02-history-must-come-from-the-runtime

History MUST be rebuilt from what the workflow runtime recorded, with each fact change and its cause, and MUST say when
older runs are gone. The data a session was evaluated with MUST be readable the same way, per
[agentme-ref-rulesaga-edr-policy-301](../platform/301-runtime.md) rule `12`. State MUST show the latest values only, with what it waits for and which actions make sense.

#### 03-pause-must-send-nothing-and-keep-time

A paused session MUST record events, evaluate rules and poll sent calls, and MUST NOT submit, cancel or compensate. Rule deadlines MUST stand still while it is paused or held, counted once however many reasons there are. It MUST NOT complete.

#### 04-retry-must-not-force-anything

A retry MUST only bring forward what the engine would do next, with the same idempotency key, and MUST be refused when nothing is scheduled.

#### 05-bulk-actions-must-be-safe-and-confirmed

Bulk MUST be limited to retry, pause, resume, claim, tag and note. It MUST preview the number of matches, require that number at execution, refuse when the matches grew by more than a tenth and report each session. Approve, settle, resolve, reopen and undo MUST be done one by one.

#### 06-stops-must-hold-calls-without-recording-them

A stop holds the calls of one task type and operation. A held call MUST NOT be recorded as sent. Calls already dispatched finish. Lifting MUST release held sessions at a given rate, and a session MUST NOT send before its turn. A held session MUST also look again by itself, so that none is stranded.

#### 07-control-failures-must-not-block-work

Sessions MUST run normally when the control workflow is missing, terminated, unreachable or slow. The API MUST report that stops cannot be read. The control workflow MUST have its own task queue, so that a backlog of sessions does not hide a stop.

#### 08-changes-must-name-an-actor

The library does no authentication or masking. The mounting application MUST authenticate, authorize per action and pass the actor; the library MUST refuse a change without one.

#### 09-overrides-must-not-be-improvised

Changing facts, outcomes or goals by hand is not supported. It MUST NOT be done by editing state or by terminating and restarting a workflow.

#### 10-undo-after-a-goal-must-compensate-one-task

An operator MAY undo the effect of one task of a session that reached its goal; before that the rules would ask for it again, so the facts MUST be changed instead. It MUST retire only that task and let the normal compensation run, keeping the goal. It is possible only while the session is still open: a completed session is never opened again, so it MUST be refused there, and the effect is undone at the provider by hand. It MUST also be refused when the effect is not known to exist or cannot be compensated, when it was already undone, and while an effect that depends on it still stands.

## References

- [agentme-ref-rulesaga-adr-policy-101](../../adrs/application/101-task-saga.md) - Task saga
- [agentme-ref-rulesaga-edr-policy-401](401-operations.md) - Monitoring and operations
