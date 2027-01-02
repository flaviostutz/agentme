---
name: agentme-ref-rulesaga-edr-policy-401-operations
description: Monitoring, stuck session detection, outage recovery, security operations and runbooks for stateful rules engines. Use when preparing a rules engine for production.
apply-to: Stateful rules engines in production
valid-from: 2026-12-29
---

# agentme-ref-rulesaga-edr-policy-401: Monitoring and operations

## Context and Problem Statement

With thousands of new sessions a day, a silent failure means money or cases lost without anyone noticing.

What must be observable and recoverable?

## Decision Outcome

**Alert on every state that needs a person, and recover lost messages by asking providers.**

### Details

#### 01-flow-and-failures-must-be-observable

Production MUST collect the Temporal SDK metrics and MUST count sessions by their search labels ([agentme-ref-rulesaga-edr-policy-402](402-operator.md) rule 01): `status:issue`, each `issue:<kind>`, `failing:<task type>` and `status:overdue`. It MUST watch the workers and backlog of every queue. Connector attempts, including those that answer `unknown` or `refused`, are in the `rulesaga.calls` log.

Production MUST also collect the engine metrics of [agentme-ref-rulesaga-edr-policy-403](403-metrics.md). The engine MUST NOT read every session to make a metric.

#### 02-stuck-sessions-must-be-detected

A session MUST alert when it has an issue (`status:issue`) or is older than its task types' declared age (`status:overdue`). A session with no pending work and no goal shows why when it is opened; it is not searchable, since a session that only waits for an input looks the same.

#### 03-lost-replies-must-be-recovered

Dispatched instances that stay pending MUST be status-polled. Webhooks are an optimisation, not the only path.

#### 04-restore-must-freeze-dispatch

After restoring Temporal from a backup, command dispatch MUST stay off until every known unsettled instance was checked with its provider. Afterwards a restored session MUST ask for the status of each task before its first send or undo. Sources MUST deliver the events since the backup again, with the same ids, one by one and in order. Tasks created after the backup can be unknown to the restored state, so the providers' own lists MUST be compared by idempotency key while dispatch is still off.

The same comparison SHOULD run daily, because it is the only way to see an answer that was wrong and never contradicted.

#### 05-late-events-must-alert

A late effect or failure (such as a bounced payment) MUST be processed or kept per [agentme-ref-rulesaga-adr-policy-102](../../adrs/application/102-evaluation.md) rule 06, and logged. So MUST an operator undo ([agentme-ref-rulesaga-edr-policy-402](402-operator.md) rule 10). Any other event for a completed session MUST be rejected and alerted.

#### 06-runbooks-must-exist

Runbooks MUST cover: stuck compensation, duplicate charge, provider outage (stop its calls, then release at a rate the provider can take, per [agentme-ref-rulesaga-edr-policy-402](402-operator.md)), failed evaluation after a deployment (`issue:rule_eval_failed`), rules that cannot run (`issue:rule_activity_failed`), restore and erasure request.

## References

- [agentme-ref-rulesaga-adr-policy-102](../../adrs/application/102-evaluation.md) - Completion
- [agentme-ref-rulesaga-edr-policy-402](402-operator.md) - Operator actions and operations API
- [agentme-ref-rulesaga-edr-policy-403](403-metrics.md) - Engine metrics
- [agentme-edr-401](../../../agentme/edrs/operations/401-service-health-check-endpoint.md) - Health checks
