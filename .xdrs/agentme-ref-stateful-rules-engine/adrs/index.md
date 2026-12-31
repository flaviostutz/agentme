# agentme-ref-stateful-rules-engine ADRs Index

Architecture of a stateful rules engine.

## Principles

- [adr-policy-001](principles/001-layers.md) - **Layered and replaceable architecture** - Facts independent from rules engine and workflow runtime

## Data

- [adr-policy-201](data/201-facts.md) - **Fact model** - Types, naming, envelope, item maps and personal data
- [adr-policy-202](data/202-catalog.md) - **Fact catalog** - Mandatory schemas and task contracts
- [adr-policy-203](data/203-aggregates.md) - **Domain modelling** - Aggregate folders, hexagonal layers, ownership, published facts, meaningful descriptions and tests

## Application

- [adr-policy-101](application/101-task-saga.md) - **Task saga** - Task lifecycle, cancel, compensation and issues
- [adr-policy-102](application/102-evaluation.md) - **Evaluation** - Recompute to convergence, sealing and completion
