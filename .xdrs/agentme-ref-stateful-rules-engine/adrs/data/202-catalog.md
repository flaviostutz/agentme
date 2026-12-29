---
name: agentme-ref-stateful-rules-engine-adr-policy-202-catalog
description: Mandatory fact catalog, schemas, task type contracts, versioning and migration for a stateful rules engine. Use when adding a fact or task type, or changing a schema.
apply-to: Stateful rules engine fact models
valid-from: 2026-12-29
---

# agentme-ref-stateful-rules-engine-adr-policy-202: Fact catalog

## Context and Problem Statement

Rules, connectors, user interfaces and monitoring all depend on the shape of facts, and sessions outlive releases.

How are facts declared, validated and changed?

## Decision Outcome

**Declare every fact and task type in a catalog that is validated at design time and at run time.**

### Details

#### 01-every-fact-must-be-in-the-catalog

Every fact a rule reads or writes MUST be declared with its name and schema. Lint MUST fail on an undeclared fact.

`FactType(description, aggregate, keyed)`, `TaskType(description, aggregate, params_model)` and
`Goal(description, aggregate, keeps, priority, model)`, listed per aggregate in `Aggregate(...)` and assembled in `<app>/models.py` with
`Catalog.from_aggregates`, carry what [agentme-ref-stateful-rules-engine-adr-policy-203](203-aggregates.md)
requires. `keyed` marks an output fact with one value per item.

#### 02-inputs-and-replies-must-be-validated

An `input` or `reply` that fails its schema MUST NOT become a fact. It MUST raise an `issue`.

#### 03-schemas-must-serve-outside-readers

Schemas MUST include what an external reader needs to act and monitor: business references, status, dates and a description. User interface hints (label, severity) SHOULD be declared in the catalog, not produced by rules.

#### 04-task-types-must-declare-their-contract

Each task type MUST declare:

- effect: `read_only`, `mutating` or `irreversible`; human work is a connector with one of these effects
- parameter and reply schemas
- key facts: the values that keep an instance valid
- whether cancel, status and compensate are supported
- compensation approval: `auto` or `approval`; for `irreversible`, how a changed request is handled
- whether the reply comes from an LLM or a person, and which facts gate an LLM reply
- poll interval, provider visibility delay and late event window
- task types whose reply it needs (`depends_on`); it is unwound before them

#### 05-stored-data-must-be-migrated

All data a session stores has one schema version, declared as `schema_version` in the models and kept in the session,
visible as `session.schema`. A change to the model of an `input`, `reply` or `goal` MUST raise it and ship a migration step,
listed by the owning aggregate. A step that changes no data MUST still be listed, as empty.

A worker MUST migrate a session before applying the next event, and MUST apply all steps or none. It then validates
every stored value against its model. A session MUST NOT hold data of two schema versions: when a step is missing or
fails, or the session has a newer schema than the worker, the worker MUST apply nothing, send nothing, raise an
`issue` and keep the events in the session, to apply them in order once a release can migrate it. Deadlines and
cleanup wait too. Workers are therefore deployed before the producers of new data.

Key values of live instances MUST be re-read after migration, so a change of representation does not redo work; an
instance whose key values were already out of date MUST still retire. Task parameters are part of an instance's
identity: changing how rules express them retires the instance. Lint compares model shapes with the manifest; it
cannot see a change of meaning or of a custom validator, which MUST be versioned by the author.

#### 06-live-task-types-must-not-be-removed

A task type or connector with unsettled instances MUST NOT be removed or changed incompatibly. Removing or renaming
a rule or task type MUST be confirmed with `lint --write --confirm <name>`, after checking the open sessions.

## References

- [agentme-ref-stateful-rules-engine-adr-policy-201](201-facts.md) - Fact types
- [agentme-ref-stateful-rules-engine-adr-policy-101](../application/101-task-saga.md) - How contracts are used
