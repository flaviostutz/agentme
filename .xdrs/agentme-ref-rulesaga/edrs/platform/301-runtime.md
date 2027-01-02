---
name: agentme-ref-rulesaga-edr-policy-301-runtime
description: Temporal as runtime for stateful rules sessions in Python - workflow and activity split, continue-as-new, state size limits, retention and environments. Use when building or operating the runtime.
apply-to: Stateful rules engines running on Temporal
valid-from: 2026-12-29
---

# agentme-ref-rulesaga-edr-policy-301: Temporal runtime and infrastructure

## Context and Problem Statement

Sessions last weeks, and Temporal limits payload and history size and requires deterministic workflow code.

How does a session run on Temporal?

## Decision Outcome

**One workflow per session owns the state; one activity processes it and one activity per task operation calls the party.** Projects use Python and `temporalio`, following [agentme-edr-103](../../../agentme/edrs/application/103-python-project-tooling.md).

### Details

#### 01-workflow-id-must-be-the-business-key

The workflow id MUST be the business key of the case. Events MUST be delivered with signal-with-start or to that id without a run id.

#### 02-logic-must-run-in-activities

Rules, reconciliation and saga steps MUST run in the `rules:eval` activity, so changing them does not break replay. Network calls MUST run only in the call activities, named `task:<task type>:<operation>`. Queues and workers follow [agentme-ref-rulesaga-edr-policy-303](303-queues.md). Temporal MUST NOT retry a call that changes something unless its task type declares `idempotent=True`.

A call activity MUST NOT reach the party more often than its declared `maximum_attempts`, also when Temporal runs it again after an operator paused or reset it: it MUST answer `unknown` instead. Operators SHOULD stop calls through the engine's operations and SHOULD NOT pause, reset, update or complete call activities in Temporal. This check does not cover a result typed in with Temporal, retries added by updating the activity's options, or a reset that also discards heartbeat details.

#### 03-continue-as-new-must-drain-first

The workflow MUST continue as new when Temporal suggests it, also when it only polls, only after the event inbox is empty, and no call is running, carrying the state, scheduled polls and event ids already seen.

#### 04-state-size-must-be-bounded

A payload is limited to 2 MB, a request to 4 MB and a run's history to 50 MB or 51,200 events, and each evaluation writes the state twice. Projects MUST set a warn and a cap size. Large bodies MUST be stored externally by reference. A payload compression codec MAY be used above the warn size. The cap MUST block new tasks, never news about existing tasks. Data MUST NOT be part of the state, which keeps only its version and a digest per data fact; changed values are written
to history per rule `12`. An event too large to travel with the state MUST be rejected at ingest, except a reply, which MUST be delivered without its body. Events waiting for a pass MUST be processed in portions, and while the history needs renewing no further pass MUST run beside a call.

A rules evaluation MUST be limited in time and memory, so that a runaway rule fails that evaluation and not the worker.

#### 05-workflow-code-must-not-change-under-open-sessions

Workers MUST be versioned and sessions pinned, so that a history is replayed only by the code that recorded it, per
[agentme-ref-rulesaga-edr-policy-302](302-releases.md).

#### 06-retention-must-exceed-session-life

Namespace retention MUST exceed the longest session plus the audit window, because closed runs are deleted after it.

#### 07-environments-must-be-reproducible

Local development and tests MUST use the Temporal test or development server. Production MUST use Temporal Cloud or a cluster with a supported database, backups and encrypted payloads, deployed per [agentme-edr-308](../../../agentme/edrs/platform/308-iac-module-and-deployment.md).

#### 08-activity-settings-must-come-from-the-task-type

Timeouts, retries, heartbeat and task queue MUST be declared in the task type and travel with the command, so that the history records how each call was scheduled. The default `schedule_to_start` of a queue MAY come from `TempoConfig`. `maximum_attempts` MUST be at least 1. The heartbeat timeout is 60 seconds unless the task type says otherwise,
so a connector MUST NOT block the event loop.

A session MUST NOT have more than `TempoConfig.calls_per_session` calls running at once (default 500, at most 2000); the others wait in the workflow. Each pass MUST record the limit, since a replay has to schedule the same activities.

#### 09-calls-must-be-traceable

Every call MUST record a log without parameters or replies in its result and heartbeats. Workers SHOULD push the SDK's metrics over OTLP. Connector errors answer `unknown` and do not count as failed activities, so alerts MUST NOT rely on that metric alone.

#### 10-a-pass-must-stop-itself-in-time

Rule evaluation in a pass MUST end within 80% of the pass timeout, and each evaluation MUST get no more than what is
left of it. A pass out of time MUST record `rule_eval_failed` with that reason and keep its events. A pass that found no free rules process in its time says nothing about the rules: it MUST fail and be retried, and no process MUST be stopped for it. A failing pass MUST be retried for `TempoConfig.pass_retry` (default 900 seconds), waiting for a worker included, before
it MUST record `rule_activity_failed` naming the cause. A later pass that succeeds clears it.

#### 11-a-session-must-never-go-back-to-older-data

A worker gets its data from a loader of the application that returns it with an integer version, which MUST grow with
every change of the values. Data that ships only as files is version `0`. The loader is called when the worker starts and
again only when a session was evaluated with a newer version than the worker has; if it is still older, the pass MUST
fail and be retried. To go back to earlier values, publish them under a new version.

```python
def load() -> tuple[Data, int]:
    prices, version = price_api.current()
    return load_data("app", {"order": {"prices": prices}}), version

Processor(MODELS, RegoEngine("app"), data=load)
```

#### 12-changed-data-must-be-recorded-in-history

When the data a session is evaluated with differs from what it last used, each changed fact MUST be written to its
history, in pieces that fit a Temporal payload, and MUST NOT be written again while unchanged. `data_used(session_id)`
reads them back for audit. A value that could not be recorded MUST be marked on the session and reported as missing;
it MUST NOT block the session. Workers MUST NOT load data from history.

## References

- [Temporal workflow limits](https://docs.temporal.io/workflow-execution/limits)
- [Temporal blob size errors](https://docs.temporal.io/troubleshooting/blob-size-limit-error)
- [Continue-as-new in Python](https://docs.temporal.io/develop/python/workflows/continue-as-new)
