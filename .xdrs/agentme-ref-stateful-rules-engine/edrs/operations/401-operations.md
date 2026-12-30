---
name: agentme-ref-stateful-rules-engine-edr-policy-401-operations
description: Monitoring, stuck session detection, outage recovery, security operations and runbooks for stateful rules engines. Use when preparing a rules engine for production.
apply-to: Stateful rules engines in production
valid-from: 2026-12-29
---

# agentme-ref-stateful-rules-engine-edr-policy-401: Monitoring and operations

## Context and Problem Statement

With thousands of new sessions a day, a silent failure means money or cases lost without anyone noticing.

What must be observable and recoverable?

## Decision Outcome

**Alert on every state that needs a person, and recover lost messages by asking providers.**

### Details

#### 01-metrics-must-cover-flow-and-failures

The system MUST export sessions by goal, stuck sessions, evaluation failures, issue items, lifecycle items and pending tasks by type. It SHOULD also export ages, connector errors and latency per provider, and state size.

#### 02-stuck-sessions-must-be-detected

A session MUST alert when it has no progress beyond its task types' declared age, an issue, a lifecycle item older than its limit, or no pending work and no goal (dead end).

#### 03-lost-replies-must-be-recovered

Dispatched instances that stay pending MUST be status-polled. Webhooks are an optimisation, not the only path.

#### 04-restore-must-freeze-dispatch

After restoring Temporal from a backup, command dispatch MUST stay off until every known unsettled instance was checked with its provider. Afterwards a restored session MUST ask for the status of each task before its first send or undo. Sources MUST deliver the events since the backup again, with the same ids, one by one and in order. Tasks created after the backup can be unknown to the restored state, so the providers' own lists MUST be compared by idempotency key while dispatch is still off.

The same comparison SHOULD run daily, because it is the only way to see an answer that was wrong and never contradicted.

#### 05-late-events-must-alert

A late effect or failure (such as a bounced payment) MUST be processed or kept per [agentme-ref-stateful-rules-engine-adr-policy-102](../../adrs/application/102-evaluation.md) rule 06, and logged. So MUST an operator undo ([agentme-ref-stateful-rules-engine-edr-policy-402](402-operator.md) rule 10). Any other event for a completed session MUST be rejected and alerted.

#### 06-runbooks-must-exist

Runbooks MUST cover: stuck compensation, duplicate charge, provider outage (stop its calls, then release at a rate the provider can take, per [agentme-ref-stateful-rules-engine-edr-policy-402](402-operator.md)), failed evaluation after a deployment, restore and erasure request.

## References

- [agentme-ref-stateful-rules-engine-adr-policy-102](../../adrs/application/102-evaluation.md) - Completion
- [agentme-ref-stateful-rules-engine-edr-policy-402](402-operator.md) - Operator actions and operations API
- [agentme-edr-401](../../../agentme/edrs/operations/401-service-health-check-endpoint.md) - Health checks
