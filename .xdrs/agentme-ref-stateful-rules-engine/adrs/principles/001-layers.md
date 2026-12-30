---
name: agentme-ref-stateful-rules-engine-adr-policy-001-layers
description: Layered architecture of a stateful rules engine - fact model, task saga, rules engine and workflow runtime as separate, replaceable parts. Use when designing or reviewing any stateful rules application.
apply-to: Stateful rules engine applications
valid-from: 2026-12-29
---

# agentme-ref-stateful-rules-engine-adr-policy-001: Layered and replaceable architecture

## Context and Problem Statement

Long-running business cases need rules, durable state and external actions. When these are mixed, replacing a rules engine or orchestrator means rewriting business behaviour.

How should a stateful rules engine be divided so that each part can be exchanged?

## Decision Outcome

**Keep the fact model and task saga pure, and attach the rules engine and the workflow runtime as adapters.** Temporal is the default workflow runtime and OPA/Rego the default rules language.

### Details

```text
app/facts        fact types, naming, catalog, validation      (pure)
app/saga         task contract, step function, connector port (pure)
app/evaluation   convergence, reconciliation, rules port      (pure)
adapters/connectors/rego   rules engine adapter
adapters/temporal    workflow runtime adapter
<app>/<aggregate>/adapters/connectors    providers of one aggregate of the application
```

#### 01-pure-core-must-not-import-runtimes

Code under `app/` MUST NOT import a workflow SDK, a rules engine or a network client. An automated test MUST enforce it.

#### 02-state-must-be-plain-data

Session state exchanged between layers MUST be JSON-serializable data. It MUST NOT contain engine or runtime objects.

#### 03-rules-must-not-depend-on-the-runtime

Rules MUST read only facts. They MUST NOT read workflow ids, clocks, environment or network.

#### 04-runtime-must-not-contain-business-logic

Workflow code MUST only wait for events, call the processing step, execute the returned commands and feed outcomes back as events.

#### 05-external-parties-must-be-connectors

Every call to an external party MUST go through a connector behind the task contract of [agentme-ref-stateful-rules-engine-adr-policy-101](../application/101-task-saga.md).

## References

- [agentme-ref-stateful-rules-engine-adr-policy-203](../data/203-aggregates.md) - Aggregate folders
- [agentme-edr-126](../../../agentme/edrs/application/126-pragmatic-hexagonal-architecture.md) - Hexagonal layering
- [agentme-ref-stateful-rules-engine-edr-policy-301](../../edrs/platform/301-runtime.md) - Temporal runtime
