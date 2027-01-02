# agentme-ref-rulesaga EDRs Index

Engineering decisions and skills for building a stateful rules engine.

## Application

- [edr-policy-101](application/101-rego-rules.md) - **Rego rule authoring** - Rule contract, supported subset and graph lint
- [edr-policy-102](application/102-connectors.md) - **Connectors, ingest and query** - Task connector contract, inbound events and session queries
- [edr-policy-103](application/103-system-tasks.md) - **System tasks** - Session tags and business counters that rules want
- [create-rulesaga-engine](application/skills/create-rulesaga-engine/SKILL.md) - **Create a stateful rules engine** - From zero to a running hello world. *(skill)*
- [model-facts-catalog](application/skills/model-facts-catalog/SKILL.md) - **Model the facts catalog** - Derive facts and task contracts from a business process. *(skill)*
- [check-rules-graph](application/skills/check-rules-graph/SKILL.md) - **Check the rules graph** - Cycles, dead ends and reachability of goals and facts. *(skill)*
- [simulate-rules](application/skills/simulate-rules/SKILL.md) - **Simulate rules** - Dry-run a scenario and inspect facts and commands. *(skill)*

## Platform

- [edr-policy-301](platform/301-runtime.md) - **Temporal runtime and infrastructure** - Workflow, activities, state size and environments
- [edr-policy-302](platform/302-releases.md) - **Releases** - Versioned workers, adapter hotfix, rollout and retiring versions
- [edr-policy-303](platform/303-queues.md) - **Task queues and workers** - Queues by workload, routing, topology and rerouting

## Operations

- [edr-policy-401](operations/401-operations.md) - **Monitoring and operations** - Stuck sessions, security operations and runbooks
- [edr-policy-402](operations/402-operator.md) - **Operator actions and operations API** - Search, history, pause, bulk, stops and safe release
- [edr-policy-403](operations/403-metrics.md) - **Metrics** - Catalog, labels, accuracy and use in tests
- [diagnose-session](operations/skills/diagnose-session/SKILL.md) - **Diagnose a session** - Explain why a case is stuck or behaved as it did. *(skill)*

## Governance

- [edr-policy-501](governance/501-testing.md) - **Testing and deploy gates** - Required stress tests, invariants, rule tests and release checks
