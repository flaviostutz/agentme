---
name: agentme-ref-rulesaga
description: Reference architecture, policies and skills for production stateful rules engines - long-running sessions, incremental facts, external tasks with cancel and compensation, built with Temporal, OPA/Rego and Python.
scope-type: reference
follows: agentme-core
apply-to: Applications that need a stateful rules engine over long-running business sessions.
valid-from: 2026-12-29
---

# agentme-ref-rulesaga Scope Overview

## Overview

This scope is a blueprint for systems where business rules are applied incrementally to facts that arrive over days or weeks: applications, approvals, orders, claims, payment processing. Rules ask for external work (payments, documents, human decisions, algorithms, LLM calls), the replies become new facts, and the engine cancels or compensates work that stops being valid.

## Content

### How it fits together

| Layer | Knows about | Replaceable by |
|---|---|---|
| Facts and task saga | nothing else | - |
| Rules engine (OPA/Rego) | facts | another engine |
| Workflow runtime (Temporal) | facts | another orchestrator |

The reference implementation is in the repository folder `rulesaga/`, with a runnable order payment example, as two
Python packages: `regosaga` (stateless rules, usable alone) and `temposaga` (sessions on Temporal, built on it).

### From zero to hello world

Use the skill [create-rulesaga-engine](edrs/application/skills/create-rulesaga-engine/SKILL.md).

### What is not covered yet

Some designed capabilities have policies but no reference code (rollout sweep and brake, dead-letter store, personal data store, read projection, restore tooling). See the [library documentation](../../rulesaga/README.md) and the [rules module](../../rulesaga/regosaga/README.md).

## Type Indexes

- [ADRs Index](adrs/index.md) - Layers, facts, task lifecycle and evaluation
- [EDRs Index](edrs/index.md) - Rules, connectors, runtime, operations and testing
