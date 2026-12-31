---
name: agentme-edr-policy-130-aggregates-and-contexts
description: Defines how to organize source code by DDD aggregate roots and bounded contexts within hexagonal architecture, including the shared folder, import directions, repositories and workflows. Use when a module has two or more aggregates.
apply-to: Modules at structure level 3 or 4
valid-from: 2026-12-30
---

# agentme-edr-policy-130: Aggregates and contexts

## Context and Problem Statement

When a module holds several business entities with rules of their own, grouping code by technical layer scatters each entity across the tree.

How should source code be organized around aggregates?

## Decision Outcome

**Put each aggregate in its own folder with its own `app/` and `adapters/`, move everything shared into `shared/`, and group aggregates into contexts when they become many.**

### Details

[agentme-edr-126](126-pragmatic-hexagonal-architecture.md) rule `11` decides when a module reaches level 3 or 4.

An **aggregate** is a group of objects that must stay consistent together. Its **aggregate root** is the only object of the group that outside code may change. An aggregate root is not the "aggregation root" of [agentme-edr-016](../principles/016-cross-language-module-structure.md), which is a parent folder holding modules.

#### 01-each-aggregate-must-own-a-folder

The folder MUST be named after the aggregate root, singular and lowercase, following the naming idiom of the language. The names `shared`, `app` and `adapters` MUST NOT be used for an aggregate or a context.

#### 02-level-3-layout

Besides aggregate folders, `src/` MUST hold only `shared/` and the files the language requires, such as a library's public index. It MUST NOT have a root `app/` or `adapters/`.

```text
src/
  order/
    index.ts                    # public surface
    app/
      order.ts                  # aggregate root
      order-line.ts
      place-order.ts            # use case
    adapters/connectors/postgres/
  payment/
    index.ts
    app/
    adapters/
      kafka/                    # entry point of this aggregate only
      connectors/stripe-api/
  shared/
    index.ts
    common/                     # values and utilities any aggregate may import
      money.ts
      logging.ts
    app/                        # logic spanning aggregates
      checkout.ts
    adapters/
      http/  cli/               # entry points serving several aggregates
      connectors/openai/        # used by several aggregates
```

#### 03-level-4-layout

A context groups related aggregates. A context folder MUST contain only aggregate folders, and `shared/` MUST stay at the root.

```text
src/
  sales/
    order/  cart/  quote/
  billing/
    invoice/  payment/  refund/
  catalog/
    product/  price-list/
  shared/
```

#### 04-shared-must-hold-everything-shared

At levels 3 and 4, `shared/` has the shape of an aggregate, and all code used by or spanning several aggregates MUST live in it: `common/`, `app/` and `adapters/`. `shared/` is not an aggregate root and MUST NOT own business entities.

#### 05-imports-must-follow-one-direction

```text
shared/adapters entry points -> shared/app -> aggregates -> shared/common, shared/adapters/connectors
```

- An aggregate MUST NOT import another aggregate, `shared/app` or a shared entry point. It refers to another aggregate by id.
- `shared/common` and `shared/adapters/connectors` MUST NOT import `shared/app` or any aggregate.
- Code outside an aggregate MUST import it only through its public surface: `index.ts`, `__init__.py`, or the exported Go names.

#### 06-aggregate-root-must-not-import-adapters

The root and entity files MUST NOT import from any `adapters/` folder, and MUST be tested without mocks. Use cases MAY import connectors of their own aggregate or of `shared/`, following [agentme-edr-126](126-pragmatic-hexagonal-architecture.md) rule `05`.

In Go, a connector imports the root's types, so a use case importing the connector would create an import cycle. The use case MUST instead declare a small interface, and the entry point MUST pass the connector in:

```go
type OrderSaver interface{ Save(Order) error }

func PlaceOrder(o Order, repo OrderSaver) error { return repo.Save(o.Submit()) }
```

Go packages named `app` MUST be imported with an alias naming the aggregate, such as `orderapp`.

#### 07-one-repository-per-aggregate

A repository MUST load and save a whole aggregate, and MUST live in that aggregate's `adapters/connectors/`. Entities other than the root MUST NOT have their own repository.

#### 08-workflows-must-follow-their-scope

A workflow of [agentme-edr-144](144-ai-workflow-development-standards.md) that touches one aggregate MUST live in `<aggregate>/app/workflows/`. A workflow spanning aggregates MUST live in `shared/app/workflows/`.

#### 09-tests-must-follow-the-source

Test and mock files follow [agentme-edr-126](126-pragmatic-hexagonal-architecture.md) rules `09` and `10`, and MUST sit beside or mirror the aggregate folders.

#### 10-related-groups-should-share-a-name-prefix

Related aggregates that have no context folder of their own SHOULD start their names with the same group name, so that they sort together and the group is visible. The group comes first, such as `lending_retail` and `lending_corporate`, never `retail_lending` and `corporate_lending`, written in the naming idiom of the language. This applies to any domain-driven grouping, such as contexts, modules, packages, services, schemas or topics, and also where the tooling allows no parent folder.

## References

- [agentme-edr-126](126-pragmatic-hexagonal-architecture.md) - Layers, adapter naming and structure levels
- [agentme-ref-stateful-rules-engine-adr-policy-203](../../../agentme-ref-stateful-rules-engine/adrs/data/203-aggregates.md) - Aggregate folders in rules engine applications
