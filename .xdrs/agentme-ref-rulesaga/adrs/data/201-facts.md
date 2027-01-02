---
name: agentme-ref-rulesaga-adr-policy-201-facts
description: Fact types including read-only data, naming, paths rules read, sources, item maps, money values and personal data in a stateful rules engine. Use when modelling facts or reviewing a fact catalog.
apply-to: Stateful rules engine fact models
valid-from: 2026-12-29
---

# agentme-ref-rulesaga-adr-policy-201: Fact model

## Context and Problem Statement

A session accumulates hundreds or thousands of facts from people, external systems and rules. Without a taxonomy it is unclear what may be recomputed, what must never be lost and who may write it.

How should facts be typed, named and structured?

## Decision Outcome

**Type every fact by who writes it and name it `type.aggregate.name`.**

A task is a request to something outside the engine. A reply is what came back for that task. An input arrived without
being requested. Data is what the rules are configured with, the same for every session.

### Details

| Type | Written by | On recompute | Meaning |
|---|---|---|---|
| `data` | the application, with the rules | read only | static or loaded values, not per session: price tables, role and limit configuration |
| `input` | outside | kept | unrequested values of one session: forms, webhooks, events |
| `reply` | outside | kept | result of a task |
| `task` | engine, from rules | reconciled | external work needed now: `pending` or `done` |
| `lifecycle` | engine | kept | retired tasks still being cancelled or compensated |
| `issue` | engine | kept while the cause exists | failures and anomalies |
| `derived` | rules | rebuilt until the session is sealed | conclusions |
| `goal` | rules | rebuilt until the session is sealed | the one terminal outcome, with its `priority` and aspects |
| `alarm` | rules | rebuilt until the session is sealed | non-blocking warnings |
| `timer` | rules | rebuilt until the session is sealed, start time kept | deadlines |

#### 01-fact-names-must-be-type-prefixed

A fact, task type and goal name MUST match `type.aggregate.name` in lowercase with underscores, such as `input.order.details`, `data.order.prices` or `derived.payment.result`. Rules read it with no wrapper around the value:

| Fact | Path in a rule |
|---|---|
| `input` | `input.<aggregate>.<name>` |
| `data` | `data.<aggregate>.<name>` |
| any other type | `input.<type>.<aggregate>.<name>` |
| one item of a fact with items | the same path followed by `[id]` |

#### 09-the-aggregate-segment-must-be-the-owner

The second segment MUST be the aggregate that owns the entry, per [agentme-ref-rulesaga-adr-policy-203](203-aggregates.md), which is also its folder. The name segment SHOULD NOT repeat the aggregate. The `reply`, `task`, `lifecycle` and `issue` facts of a task carry the aggregate and name of its task type.

#### 10-the-engine-segment-is-reserved

No aggregate MAY be named `engine`. The engine reports its own problems as `issue.engine.rules` and rejected events as
`issue.engine.ingest`. Because rule paths start with the aggregate, no aggregate MAY be named like a fact type, `system`,
`rules`, `lib` or `facts` either.

#### 02-rules-must-write-only-rule-types

Rules MUST write only `derived`, `task`, `goal`, `alarm` and `timer`. `input` and `data` are read only, and lint MUST fail on a rule that writes them. A rule removes a fact by no longer producing it. Rules report business problems with `alarm`, never `issue`.

#### 03-repeating-records-must-be-item-maps

Repeating records MUST be a map keyed by a stable business id: an `items` attribute of an `input` or `data` model, and
`{item: value}` for replies, tasks and keyed rule outputs. Arrays and positional keys are forbidden for them. Item ids
MUST NOT contain `:` or `/`.

#### 04-facts-should-be-cohesive

One fact SHOULD group related attributes that change together (10 to 30 fields). Signals that rules react to SHOULD be separate facts. A whole profile MUST NOT be one fact.

#### 05-facts-must-carry-provenance

Each fact MUST record its source (event id, task instance or rule) and update time. The value rules read holds neither:
for rule outputs, the rules that gave them are listed under `sources` of the result, by fact name, with `as_of` once the
session is sealed. A task and its reply MUST reference each other. A source that can deliver values out of order MUST send a sequence number; a value that is not newer MUST be ignored.

#### 06-money-must-not-be-float

Fact values MUST NOT contain binary floating point numbers for money. Use integers in minor units or decimal strings per [agentme-edr-105](../../../agentme/edrs/application/105-monetary-calculation-precision.md).

#### 07-personal-data-must-be-referenced

Workflow history cannot be edited, so facts MUST hold references to personal data, with values in an external erasable store. Errors and raw payloads MUST also be stored by reference. Derived facts MUST NOT copy the values back. `data` MUST NOT hold secrets or personal data: it is recorded in plain text
in the history of every session that used it.

#### 08-erasure-must-settle-first

An erasure request MUST stop new tasks, settle in-flight tasks that need the data within the legal deadline, then erase. Work that cannot settle in time MUST escalate to a person, per [agentme-adr-201](../../../agentme/adrs/data/201-personal-data-retention-and-erasure.md).

## References

- [agentme-ref-rulesaga-adr-policy-202](202-catalog.md) - Catalog and schemas
