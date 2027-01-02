---
name: agentme-ref-rulesaga-edr-policy-403-metrics
description: Catalog, labels, meaning and accuracy of the metrics of a stateful rules engine - sessions, rule evaluation, facts, tasks, signals and connector calls. Use when monitoring, testing or benchmarking a rules engine.
apply-to: Stateful rules engines
valid-from: 2027-01-02
---

# agentme-ref-rulesaga-edr-policy-403: Metrics

## Context and Problem Statement

Rule time, task outcomes and provider latency cannot be seen from session labels, and reading every session to compute them does not scale.

Which metrics does the engine record, and how far can they be trusted?

## Decision Outcome

**The engine pushes a fixed set of metrics over OTLP through the Temporal SDK, as things happen.**

### Details

#### 01-metrics-must-be-pushed-over-otlp

Metrics MUST go out over OTLP with the Temporal SDK meters, together with the SDK's own `temporal_*` metrics, which cover worker starts and activity slots. The engine MUST NOT keep totals in session state. A runtime MUST set the histogram buckets per unit below and a resource attribute `instance` of host and process id.

Every engine metric and rule counter MUST carry the labels `app` and `build_id`; the SDK's `temporal_*` metrics carry neither. Each engine metric MUST have a description of fewer than 20 words.

`instance` is not a label of the data points. The collector MUST turn it into one, or the series of two worker processes collide. With the Prometheus exporter of the OpenTelemetry collector:

```yaml
exporters:
  prometheus:
    endpoint: 0.0.0.0:8889
    resource_constant_labels:
      included: [instance]
```

Prometheus MUST scrape it with `honor_labels: true`, so that its own `instance` of the scrape target does not replace it.

#### 02-session-and-rule-metrics

The engine MUST record these.

| Name | Type, unit, extra labels | Meaning |
|---|---|---|
| `workflow_start_total` | counter | Sessions started for the first time |
| `workflow_goal_total` | counter, `goal` | Sessions that reached their first goal |
| `workflow_completed_total` | counter | Sessions completed with nothing left open |
| `workflow_goal_duration` | histogram s, `goal` | Start to first goal |
| `workflow_state_size` | histogram bytes | Session state after a pass |
| `rule_eval_duration` | histogram ms | Rule evaluation and task reconciliation until convergence |
| `rule_eval_rounds_total` | histogram | Rounds needed to converge |
| `ruleset_facts_size` | gauge | Fact types in the catalog |
| `ruleset_rules_size` | gauge | Rules that write an output |
| `rule_facts_active_size` | histogram, `type` | Facts active after a pass |
| `rule_facts_changes_size` | histogram, `type`, `op`=inserted, updated, removed | Facts changed by a pass |
| `ruleset_load_duration` | histogram ms, `kind`=rules, data | Time a worker took to load rules or data |
| `signals_received_total` | counter, `kind`, `name`, `status`, `channel` | Events recorded by sessions |
| `issue_raised_total` | counter, `kind` | Issues newly raised |
| `timer_fired_total` | counter, `name` | Timers that fired |

Late and unmatched sessions count no start, goal or completion.

`type` is a fact type of the session (not `data`), and a fact of several items counts once per item. Every type and `op` is recorded, including zeros, and `active` = previous `active` + `inserted` - `removed`. Unchanged facts are `active` - `inserted` - `updated`.

`signals_received_total` counts each event once, whatever its redeliveries; timer checks and unchanged polls are not events. `kind` is `input`, `reply`, `operator` or `other`; `channel` is `webhook` or the call operation.

`ruleset_load_duration` is reported by the next pass of the worker process. The `opa` engine reports no rules load.

#### 03-task-metrics

The engine MUST record these per transition, with `task_type`:

| Name | Type, unit, extra labels | Meaning |
|---|---|---|
| `task_total` | counter, `outcome`=created, done, cancelled, compensated, settled | Task transitions |
| `task_duration` | histogram s | Creation to done |
| `task_approval_duration` | histogram s | Wait for approval before the first send |
| `task_reply_duration` | histogram s, `op`=submit, compensate, `channel` | First send to the provider's first final answer |

`cancelled` is a task retired without effect, including one never sent.

#### 04-connector-call-metrics

One per attempt that reached a connector, with `task_type`, `op`=submit, poll, cancel, compensate, poll_undo, and `queue` (without the application prefix):

| Name | Type, unit, extra labels | Meaning |
|---|---|---|
| `task_call_total` | counter, `status` | Attempts by answer |
| `task_call_duration` | histogram ms, `status` | Time of the connector method |
| `task_call_error_total` | counter, `error` | Attempts that raised; `error` is the exception class |
| `task_call_retry_total` | counter | Second or later attempts |
| `task_call_wait_duration` | histogram ms | Attempt scheduled to started |
| `task_call_skipped_total` | counter, `reason`=frozen, exhausted, stopped | Calls answered without the provider |

`status` is an answer status of the connector contract, `retried` when Temporal will try again, or `cancelled` when the attempt timed out or the worker stopped. A skipped call counts only in `task_call_skipped_total`.

Connector exceptions are answered as `unknown`, so SDK activity failures MUST NOT be used to count them.

```
task_call_duration{task_type="task.payment.charge",op="submit",status="pending",queue="io",...}
task_call_error_total{task_type="task.payment.charge",op="submit",error="ConnectTimeout",queue="io",...}
```

#### 05-metrics-are-not-exact

A killed worker can lose about the last second. A retried workflow task or a restored backup can count twice. Metrics MUST NOT be used for billing, audit or reconciliation.

#### 06-labels-must-be-bounded

Labels MUST come from the catalog, the engine or literals of the rules. Session ids, item ids, fact values and text a caller sends MUST NOT be labels: an unknown input name is `unknown`.

#### 07-metrics-must-not-affect-sessions

Deriving and recording MUST NOT fail an evaluation, an activity or a workflow task. A metric that fails is logged and left out. Replaying a history MUST NOT record again.

#### 08-rule-counters

Counters of rules MUST be recorded as [agentme-ref-rulesaga-edr-policy-103](../application/103-system-tasks.md) rules `03` and `04` say, under the name the rule gives.

#### 09-tests-and-benchmarks-must-read-metrics

Every engine metric MUST have a test of its exact value and labels. Tests and benchmarks that report time or counts MUST take them from these metrics when one exists, and stress tests MUST check that counts match what happened.

## References

- [agentme-ref-rulesaga-edr-policy-103](../application/103-system-tasks.md) - Rule counters
- [agentme-ref-rulesaga-edr-policy-401](401-operations.md) - Alerts and runbooks
- [agentme-ref-rulesaga-edr-policy-501](../governance/501-testing.md) - Tests and release gates
