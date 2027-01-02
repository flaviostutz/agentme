---
name: agentme-ref-rulesaga-adr-policy-001-layers
description: Layered architecture of a stateful rules engine - fact model, task saga, rules engine and workflow runtime as separate, replaceable parts. Use when designing or reviewing any stateful rules application.
apply-to: Stateful rules engine applications
valid-from: 2026-12-29
---

# agentme-ref-rulesaga-adr-policy-001: Layered and replaceable architecture

## Context and Problem Statement

Long-running business cases need rules, durable state and external actions. When these are mixed, replacing a rules engine or orchestrator means rewriting business behaviour.

How should a stateful rules engine be divided so that each part can be exchanged?

## Decision Outcome

**Keep the fact model and task saga pure, and attach the rules engine and the workflow runtime as adapters.** Temporal is the default workflow runtime and OPA/Rego the default rules language.

### Details

```text
regosaga    stateless rules, no side effects
  app/facts        fact types, naming, catalog, validation      (pure)
  app/evaluation   rounds until facts stop changing, rules port (pure)
  app/graph        lint, schemas, diagrams                      (pure)
  adapters/connectors/rego   rules engine adapter
temposaga   stateful sessions, depends on regosaga
  app/saga         task contract, step function, connector port (pure)
  app/evaluation   events, task reconciliation, goals           (pure)
  adapters/temporal   workflow runtime adapter
<app>/<aggregate>/adapters/connectors    providers of one aggregate of the application
```

#### 01-pure-core-must-not-import-runtimes

Code under `app/` MUST NOT import a workflow SDK, a rules engine or a network client. An automated test MUST enforce it.

#### 02-state-must-be-plain-data

Session state exchanged between layers MUST be JSON-serializable data. It MUST NOT contain engine or runtime objects.

#### 03-rules-must-not-depend-on-the-runtime

Rules MUST read only facts. They MUST NOT read workflow ids, clocks, environment or network. Time reaches them only as
timers and business inputs, per [agentme-ref-rulesaga-adr-policy-102](../application/102-evaluation.md) rule `09`.

#### 04-runtime-must-not-contain-business-logic

Workflow code MUST only wait for events, call the processing step, execute the returned commands and feed outcomes back as events.

#### 05-external-parties-must-be-connectors

Every call to an external party MUST go through a connector behind the task contract of [agentme-ref-rulesaga-adr-policy-101](../application/101-task-saga.md).

#### 06-rules-must-be-usable-without-the-runtime

Rule evaluation MUST be one call with facts in and facts out, keeping no state between calls beyond the loaded rules
and data, and causing no side effect. Its
module (`regosaga`) MUST NOT import the runtime module (`temposaga`), a workflow SDK or a web library, and the runtime
MUST import only what the rules module publishes. An automated test MUST enforce both.

## References

- [agentme-ref-rulesaga-adr-policy-203](../data/203-aggregates.md) - Aggregate folders
- [agentme-edr-126](../../../agentme/edrs/application/126-pragmatic-hexagonal-architecture.md) - Hexagonal layering
- [agentme-ref-rulesaga-edr-policy-301](../../edrs/platform/301-runtime.md) - Temporal runtime
