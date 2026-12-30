---
name: agentme-ref-stateful-rules-engine-adr-policy-203-aggregates
description: DDD-inspired organisation of a stateful rules application - one folder per aggregate with its facts, rules, diagrams and hexagonal layers, write ownership, published facts, glossary, rule ids and mirrored tests. Use when modelling a process or deciding where a fact, rule or connector goes.
apply-to: Stateful rules engine applications
valid-from: 2026-12-29
---

# agentme-ref-stateful-rules-engine-adr-policy-203: Domain modelling

## Context and Problem Statement

With hundreds of rules, nobody can find what changes a fact or predict what a change affects unless rules, facts and
task processors are organised the same way.

How is an application divided so that each part can be understood and troubleshot alone?

## Decision Outcome

**Divide the application into aggregates; each owns its facts, the rules that write them and its task processors.**

### Details

```text
<app>/
  models.py                     assembles the facts.py and tasks.py of every aggregate into MODELS
  manifest.json                 build fingerprint and data derived from the rules; read at run time
  _generated/                    never edited, never read at run time
    rules-all-graph.json        facts with their attributes, glossary, rules, files, dependencies, edges
    rules-roots.mmd             aggregate roots and the facts they publish to each other
    rules-<aggregate>.mmd       the rules of one aggregate
  shared/
    adapters/<inbound>/         entry points that span aggregates, such as cli/ or http/
    rules/<topic>.rego          rules that write facts of several aggregates
  <aggregate>/
    facts.py                    fact and goal models, facts, goals and glossary
    tasks.py                    params and reply models and task types, when the aggregate has tasks
    rules/<topic>.rego          its rules
    app/                        algorithms of the aggregate, when it has any
    adapters/connectors/        its providers and task processors
tests/<app>/<aggregate>/        mirrors the source: scenarios and unit tests of the aggregate
```

#### 01-folders-must-be-aggregate-roots

An aggregate is a business entity with its own consistency rules, such as an order or a payment. Everything about it
MUST live in its folder: facts, rules, algorithms and connectors. Only generated views are collected in `_generated/`. The application folder MUST
NOT be divided into technical layers first.

#### 02-hexagonal-layers-must-be-kept-inside-an-aggregate

Inside an aggregate, business code MUST be in `app/` and code reaching external systems in `adapters/connectors/`,
with the meaning and naming of [agentme-edr-126](../../../agentme/edrs/application/126-pragmatic-hexagonal-architecture.md).
`app/` MUST NOT import a connector's provider library. Inbound adapters that serve several aggregates MUST be in
`shared/adapters/`. An aggregate MUST NOT import code of another aggregate.

#### 03-every-fact-has-one-owner

Every input, output fact, task type and goal MUST belong to the one aggregate that lists it: facts and goals in the
`Aggregate` of its `facts.py`, task types in its `tasks.py`.
The `reply`, `task`, `lifecycle` and `issue` facts of a task belong to the aggregate of the task.

#### 04-only-the-owner-may-write

A rule MUST write only facts of the aggregate folder it lives in. A rule is placed by what it writes, not by what
triggers it.

#### 05-shared-is-the-only-exception

Rules of one concern that must write facts of several aggregates MUST live in the `shared` aggregate. A `shared`
package MUST write facts of at least two aggregates, and `shared` MUST NOT own facts, tasks or goals.

#### 06-only-published-facts-may-be-read-across-aggregates

A fact another aggregate reads, in a rule or as a task's key fact, MUST be marked in its definition: `published=True`
for facts, `published=(...)` for the kinds of a task type. An aggregate SHOULD publish a conclusion
(`derived.payment.result`) and keep its task, reply and lifecycle facts private. Publishing is a promise to readers:
changing a published fact MUST be treated as an interface change.

#### 07-dependencies-must-be-minimal

An aggregate SHOULD depend on another through one published fact, or a very small set. A missing conclusion MUST mean
"not allowed". `_generated/rules-roots.mmd` MUST be reviewed when an edge is added.

#### 08-aggregates-must-refer-to-each-other-by-id

Facts MUST point to other aggregates by their ids, used as item ids. They MUST NOT copy another aggregate's data,
except the values a published conclusion is about, such as the amount that was cleared.

#### 09-each-aggregate-must-have-a-glossary

`Aggregate(glossary=...)` MUST define, in more than 5 and fewer than 50 words, every word used in the names of its
facts, tasks, goals and attributes. A term MUST be used with the same meaning everywhere in the aggregate.

#### 10-facts-and-attributes-must-be-meaningful

Every fact, task and goal MUST have a description of more than 5 and fewer than 50 words. Every model attribute MUST
be declared with `attribute(description)`, a description of more than 5 and fewer than 50 words that says why the
value is relevant to the business and to the customer. When it has no relevance to one of them, the description
covers the other. Lint checks only the length; the content is checked in review.

#### 11-rule-ids-must-say-the-intent

A rule id MUST be `<aggregate>.<verb>_<object>`, saying what the rule intends, such as
`payment.charge_cleared_order`, not how it tests it.

#### 12-rule-files-group-connected-rules

A rule file MUST hold rules connected by the facts they produce and consume, so one flow can be followed in one
place. Grouping by subject MAY be used in addition. A file MUST have at most 2000 words, code and descriptions
included.

#### 13-scenario-tests-must-mirror-the-aggregates

Every aggregate with rules MUST have business scenarios in `tests/<app>/<aggregate>/`, one JSON file each with a
`description`, the `events` and what it `expect`s (`goal` and `commands`). `stateful-rules scenarios` MUST pass in
`make test`. Unit tests of its code are in the same folder, mirroring the source path.

#### 14-generated-files-are-for-development-only

Files in `_generated/` MUST NEVER be used at run time. They exist only for development and documentation: no engine,
worker, rule or connector may read or import them, and the application MUST run with the folder absent.

#### 15-generated-files-must-match-the-code

`_generated/` MUST be produced only by the tool, committed and never edited by hand. Lint MUST build its content again
from the `.rego` files and the pydantic models and fail when a file differs, is missing or is left over, so it is
always in sync with the code.

#### 16-pydantic-is-the-only-schema-source

Fact and attribute schemas MUST be declared only as pydantic models. No schema file is kept: lint builds the schema in
memory to check the rules, and `rules-all-graph.json` documents each attribute with its type and description.

## Conflicts

* Conflict with [agentme-edr-126](../../../agentme/edrs/application/126-pragmatic-hexagonal-architecture.md) rule `11`
  * Summary: applications of this scope use the aggregate layout at any size and with any number of aggregates.
  * Reason to accept: rules, facts and processors of one aggregate change together, and the tooling relies on the folders.
* Conflict with [agentme-edr-130](../../../agentme/edrs/application/130-aggregates-and-contexts.md) rules `02` and `05`
  * Summary: `models.py`, `manifest.json` and `_generated/` sit at the application root, and entry points and `models.py`
    import aggregate modules directly instead of through a public surface.
  * Reason to accept: the engine loads the catalog, rules and connectors by these paths.

#### 17-search-tags-must-be-declared-by-their-owner

A tag read from facts MUST be declared in the aggregate that owns the input, as `tags={"customer_id": "input.order.details.customer_id"}`, and MUST point to a text or whole number attribute. Lint MUST refuse any other path and a key declared twice. A tag MUST NOT carry personal data: it is readable by everyone who can search.

#### 18-task-types-must-be-in-tasks-py

Task types of an aggregate, with their params and reply models, MUST be declared in `<aggregate>/tasks.py` as
`TASKS`, not in `facts.py`. The root `models.py` MUST attach them,
`replace(payment.AGGREGATE, tasks=payment_tasks.TASKS)`, inside `Catalog.from_aggregates`. Lint MUST fail when a
`facts.py` uses `TaskType` or a task is not named in the `tasks.py` of its aggregate.

## References

- [agentme-ref-stateful-rules-engine-edr-policy-101](../../edrs/application/101-rego-rules.md) - Rule contract, descriptions and lint
- [agentme-ref-stateful-rules-engine-adr-policy-202](202-catalog.md) - Catalog contracts
- [agentme-edr-130](../../../agentme/edrs/application/130-aggregates-and-contexts.md) - Aggregate folders and the `shared/` folder
- [agentme-edr-103](../../../agentme/edrs/application/103-python-project-tooling.md) - Mirrored test folders
