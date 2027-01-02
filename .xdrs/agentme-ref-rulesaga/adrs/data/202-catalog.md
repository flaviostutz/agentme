---
name: agentme-ref-rulesaga-adr-policy-202-catalog
description: Mandatory fact catalog, schemas, data models, task type contracts, contracts for a stateful rules engine. Use when adding a fact or task type, or changing a schema.
apply-to: Stateful rules engine fact models
valid-from: 2026-12-29
---

# agentme-ref-rulesaga-adr-policy-202: Fact catalog

## Context and Problem Statement

Rules, connectors, user interfaces and monitoring all depend on the shape of facts, and sessions outlive releases.

How are facts declared, validated and changed?

## Decision Outcome

**Declare every fact and task type in a catalog that is validated at design time and at run time.**

### Details

#### 01-every-fact-must-be-in-the-catalog

Every fact a rule reads or writes MUST be declared with its name and schema. Lint MUST fail on an undeclared fact.

`FactType(description, aggregate, keyed)`, `TaskContract(description, aggregate, params_model)` (extended by `TaskType`
with how a session runs it) and
`Goal(description, aggregate, keeps, priority, model)`, listed per aggregate (facts and goals in `facts.py`, task types in `tasks.py`) and assembled in
`<app>/models.py` with `Catalog.from_aggregates`, carry what [agentme-ref-rulesaga-adr-policy-203](203-aggregates.md)
requires. `keyed` marks an output fact with one value per item.

Data is declared as one root pydantic model per aggregate, `Aggregate(data=OrderData)`. Each of its attributes is the
fact `data.<aggregate>.<attribute>`, MUST have a model of its own, and is required or optional as the root model says;
an optional one MUST default to `None`.

```python
class OrderData(BaseModel):
    prices: PriceTable = attribute("...")
    promotions: Promotions | None = attribute("...", default=None)
```

#### 02-inputs-and-replies-must-be-validated

An `input` or `reply` that fails its schema MUST NOT become a fact. It MUST raise an `issue`.

Data, inputs, rule outputs and task params MUST be checked strictly: no unknown attribute and no conversion of types.
Data that fails MUST stop the ruleset or worker from being created. A reply MAY carry attributes its model does not know,
because providers add them.

#### 03-schemas-must-serve-outside-readers

Schemas MUST include what an external reader needs to act and monitor: business references, status, dates and a description. User interface hints (label, severity) SHOULD be declared in the catalog, not produced by rules.

#### 04-task-types-must-declare-their-contract

Each task type MUST declare:

- effect: `read_only`, `mutating` or `irreversible`; human work is a connector with one of these effects
- parameter and reply schemas
- key facts: the values that keep an instance valid
- `mode`: `sync` or `async`, and whether poll, cancel and compensate are supported
- compensation approval: `auto` or `approval`; for `irreversible`, how a changed request is handled
- whether the reply comes from an LLM or a person, and which facts gate an LLM reply
- poll interval, how it grows while answers do not change (`poll_backoff`, `poll_max`), provider visibility delay and
  late event window; `poll_max` SHOULD stay below the rule deadlines that wait for the task
- whether its prerequisites may be undone before it (`allows_upstream_undo_first`, default `False`; read the examples in
  [agentme-ref-rulesaga-adr-policy-101](../application/101-task-saga.md) rule `06` before setting it)

Which task types a task depends on MUST NOT be declared: lint derives them from the replies its rules stand on and
records them in `manifest.json`.

#### 05-contracts-must-not-change-under-open-sessions

A session keeps the catalog it started with, per
[agentme-ref-rulesaga-adr-policy-102](../application/102-evaluation.md) rule `07`. There is no schema
version and no migration: a changed model, task type or goal MUST apply only to sessions started on the new release.

## References

- [agentme-ref-rulesaga-adr-policy-201](201-facts.md) - Fact types
- [agentme-ref-rulesaga-adr-policy-101](../application/101-task-saga.md) - How contracts are used
