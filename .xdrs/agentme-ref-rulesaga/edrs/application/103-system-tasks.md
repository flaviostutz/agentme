---
name: agentme-ref-rulesaga-edr-policy-103-system-tasks
description: System tasks that rules want to tag a session or add to a business counter, which run nothing. Use when writing or reviewing rules that use task.system.tag or task.system.metric_add_counter.
apply-to: Rules of stateful rules engines
valid-from: 2027-01-02
---

# agentme-ref-rulesaga-edr-policy-103: System tasks

## Context and Problem Statement

Rules know business facts that search and dashboards need, but must not call anything to publish them.

How do rules tag sessions and count business events?

## Decision Outcome

**Rules want a `task.system.*` task. It runs nothing: the engine reads it as a statement about the session.**

### Details

#### 01-system-tasks-must-run-nothing

A system task MUST NOT create a task instance, connector call or `task`, `reply` or `lifecycle` fact, and no rule MUST read it. It MUST NOT fail an evaluation: one that cannot be used is left out with a warning. Lint MUST refuse any name under `task.system.` other than the two below.

#### 02-tags-must-have-a-literal-subject

`task.system.tag` labels the session:

```rego
task contains {"name": "task.system.tag", "item": "segment", "params": {"tag": concat(":", ["customer", segment])},
               "rule": "order.tag_segment"} if segment := input.customer.profile.segment
```

`tag` MUST be a literal `subject:name` or `concat(":", ["subject", value])` with a literal subject. Both sides use `a-z 0-9 - _ . /`, start with a letter and make at most 50 characters. At most 10 tags are kept and `item` is not used. A tag is dropped when no longer wanted and stays when a goal is reached while it is wanted.

#### 03-counters-must-have-bounded-series

`task.system.metric_add_counter` adds to a counter:

```rego
task contains {"name": "task.system.metric_add_counter", "item": order.order_id,
               "params": {"name": "orders_amount_minor_total", "description": "Amount of orders, in minor units.",
                          "value": order.amount_minor, "attributes": {"postage": "free"}},
               "rule": "order.count_free_postage_amount"} if order.amount_minor >= 20000
```

| Param | Rule |
|---|---|
| `name` | required literal, `[a-z][a-z0-9_]*`, at most 50 characters; not an engine metric name, not starting `temporal_` |
| `description` | required literal of at most 200 characters, the same in every rule that uses the name |
| `value` | required whole number, not negative; MAY come from a fact |
| `attributes` | optional object of at most 5 literal keys and values of at most 50 characters; not `app`, `build_id` or `instance` |

No other param is allowed. Lint MUST refuse an attribute that comes from a fact or `concat`: every distinct value is a new series in the metrics backend. To split by a fact, write one rule per value. Personal data MUST NOT be used.

#### 04-counters-must-count-once-at-the-first-goal

Nothing is counted while the session is open. At its first goal the engine MUST add what the rules wanted in that evaluation, once per session: a value or fact corrected before the goal replaces the earlier one, and a metric no longer wanted is not counted. A reopen and a later goal MUST add nothing. A session without a goal counts nothing.

Within one evaluation there is one value per name, attributes and `item` (the last `rule` id wins), and the items of one name and attributes are summed. `item` MUST therefore identify what is counted. At most 100 series per session are kept; further ones are skipped.

Counters are monitoring figures and MUST NOT be used for billing or audit, per [agentme-ref-rulesaga-edr-policy-403](../operations/403-metrics.md) rule `05`.

#### 05-scenarios-should-check-counters

A scenario of [agentme-ref-rulesaga-edr-policy-101](101-rego-rules.md) rule `13` SHOULD state the expected counters, keyed `name{key=value}`:

```json
"expect": {"goal": "goal.order.completed", "metrics": {"orders_amount_minor_total{postage=paid}": 4000}}
```

## References

- [agentme-ref-rulesaga-edr-policy-101](101-rego-rules.md) - Rule authoring and lint
- [agentme-ref-rulesaga-edr-policy-402](../operations/402-operator.md) - Labels and search
- [agentme-ref-rulesaga-edr-policy-403](../operations/403-metrics.md) - Engine metrics
