---
name: agentme-ref-stateful-rules-engine-edr-policy-301-runtime
description: Temporal as runtime for stateful rules sessions in Python - workflow and activity split, continue-as-new, state size limits, releases and environments. Use when building or operating the runtime.
apply-to: Stateful rules engines running on Temporal
valid-from: 2026-12-29
---

# agentme-ref-stateful-rules-engine-edr-policy-301: Temporal runtime and infrastructure

## Context and Problem Statement

Sessions last weeks, and Temporal limits payload and history size and requires deterministic workflow code.

How does a session run on Temporal?

## Decision Outcome

**One workflow per session owns the state; one activity processes it and one executes a command.** Projects use Python and `temporalio`, following [agentme-edr-103](../../../agentme/edrs/application/103-python-project-tooling.md).

### Details

#### 01-workflow-id-must-be-the-business-key

The workflow id MUST be the business key of the case. Events MUST be delivered with signal-with-start or to that id without a run id.

#### 02-logic-must-run-in-activities

Rules, reconciliation and saga steps MUST run in the processing activity, so changing them does not break replay. Network calls MUST run only in the execute activity. Activities MUST NOT retry mutating calls automatically.

#### 03-continue-as-new-must-drain-first

The workflow MUST continue as new when Temporal suggests it, also when it only polls, only after the event inbox is empty, and no call is running, carrying the state, scheduled polls and event ids already seen.

#### 04-state-size-must-be-bounded

A payload is limited to 2 MB, a request to 4 MB and a run's history to 50 MB or 51,200 events, and each evaluation writes the state twice. Projects MUST set a warn and a cap size. Large bodies MUST be stored externally by reference. A payload compression codec MAY be used above the warn size. The cap MUST block new tasks, never news about existing tasks. An event too large to travel with the state MUST be rejected at ingest, except a reply, which MUST be delivered without its body. Events waiting for a pass MUST be processed in portions, and while the history needs renewing no further pass MUST run beside a call.

A rules evaluation MUST be limited in time and memory, so that a runaway rule fails that evaluation and not the worker.

#### 05-workflow-code-must-not-change-under-open-sessions

Workflow code is not versioned or patched, so each session MUST be served by the release that started it, per
[agentme-ref-stateful-rules-engine-adr-policy-102](../../adrs/application/102-evaluation.md) rule `07`.

#### 06-retention-must-exceed-session-life

Namespace retention MUST exceed the longest session plus the audit window, because closed runs are deleted after it.

#### 07-environments-must-be-reproducible

Local development and tests MUST use the Temporal test or development server. Production MUST use Temporal Cloud or a cluster with a supported database, backups and encrypted payloads, deployed per [agentme-edr-308](../../../agentme/edrs/platform/308-iac-module-and-deployment.md).

## References

- [Temporal workflow limits](https://docs.temporal.io/workflow-execution/limits)
- [Temporal blob size errors](https://docs.temporal.io/troubleshooting/blob-size-limit-error)
- [Continue-as-new in Python](https://docs.temporal.io/develop/python/workflows/continue-as-new)
