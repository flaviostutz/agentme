---
name: agentme-edr-policy-134-adapter-lifecycle-contract
description: Defines the common interface of interchangeable adapters or connectors that a framework, rules engine, saga or job runner drives - submit, poll, cancel, compensate, declared capabilities, idempotency context and seven execution states such as pending, completed, partial and unknown. Use when designing or reviewing a connector interface for external systems.
apply-to: Production-grade code where generic orchestration drives two or more adapters with side effects behind one interface. Agent skills are exempt.
valid-from: 2026-12-31
---

# agentme-edr-policy-134: Adapter lifecycle contract

## Context and Problem Statement

A framework that drives many external systems needs one answer from all of them. Adapters that invent their own methods and states make retry, cancel and undo logic wrong or repeated.

Question: Which interface must interchangeable adapters implement?

## Decision Outcome

**Every adapter implements `submit`, declares which of `poll`, `cancel` and `compensate` it also has, and answers with one result type whose state never hides doubt.**

A single connector with no generic orchestration stays a plain function, per [agentme-edr-126](126-pragmatic-hexagonal-architecture.md) rule `05`. This is not about the agent skills of [agentme-edr-127](127-external-system-adapter-skills.md). How to call, retry, wait and operate is defined in [agentme-edr-131](131-outbound-integration-calls.md), [agentme-edr-132](132-webhooks-and-async-completion.md) and [agentme-edr-133](133-integration-resilience-and-operations.md).

### Details

An **adapter** performs one kind of operation on one external system, such as "charge a card". The **orchestrator** is the generic code that calls adapters. A **request** is one intended effect, named by its `key`.

#### 01-methods-must-be-the-standard-four

Adapters MUST use these method names, in the casing of the language:

| Method | Does | Required |
|---|---|---|
| `submit(context)` | Asks for the effect or the answer | Always |
| `poll(context)` | Reports what happened to the request | When declared |
| `cancel(context)` | Tries to stop an unfinished request | When declared |
| `compensate(context)` | Undoes the effect of a finished request, such as a refund | When declared |
| `list_effects(since)` | Lists what the system holds per `key`, for reconciliation | When declared |


#### 02-capabilities-must-be-declared

Each adapter MUST declare its effect (`read-only`, `mutating` or `irreversible`, per [agentme-edr-131](131-outbound-integration-calls.md) rule `02`) and the methods it has. It MUST NOT offer a method that does nothing and reports success.

- A `mutating` adapter MUST have `compensate`. An `irreversible` one MUST NOT.
- An adapter whose `submit` can end `pending` or `unknown` MUST have `poll`, unless the system deduplicates by `key`, in which case `submit` MAY be sent again.
- An adapter SHOULD have `list_effects` when the system can list its records.

#### 03-every-call-must-receive-one-context

Every method except `list_effects` MUST receive one context holding the `key` (idempotency key), the original parameters and the `external_id` when already known. `poll` and `cancel` MUST work from the `key` alone, because a lost reply leaves no `external_id`.

`compensate` MUST receive the original parameters and the original `external_id` under its own `key`, derived from the original (`<key>.undo`). The undo is a request like any other and is polled with that key.

#### 04-results-must-use-one-type

```text
ExecutionResult
  status        one of the seven states of rule 05
  external_id?  the system's own reference
  output?       the answer, or the amounts and items affected
  detail?       the system's code or message, as evidence for operators
```

A framework MAY add fields.

#### 05-status-must-be-one-of-seven

`status` answers one question: did the request named by `key` have its effect? Examples use a payment.

| State | Meaning | Examples | The orchestrator |
|---|---|---|---|
| `pending` | The system has the request and is not finished | Transfer settles tomorrow; job queued; decline the provider may still retry into success | Waits or polls |
| `completed` | The effect happened in full | Card charged; credit score answered "310"; lookup answered "no such customer" (empty `output`) | Uses `output`; may `compensate` |
| `partial` | Part of the effect happened and no more will | 30 of 50 euros captured; 3 of 5 items shipped | Reads `output`; accepts or compensates that part |
| `refused` | The system said no; nothing happened | Final "insufficient funds"; unsupported currency | Does not resend as is |
| `no_effect` | Proven that nothing happened, without a refusal | Cancelled before running; connection refused before sending; job "failed, rolled back" | May send again |
| `not_found` | The system has no record of this `key` | `poll` after a timed-out `submit` finds nothing | Waits a declared delay, then resends the same `key` |
| `unknown` | The adapter cannot tell | Read timeout after sending; HTTP 502; unreadable reply | Polls; never assumes success or failure |

- When more of a partial effect may still happen, the status MUST be `pending`.
- A duplicate-key answer (such as HTTP 409) MUST NOT become `refused`; report the state of the original request.
- A timeout after sending MUST be `unknown`, never `no_effect`.
- A state is the latest known answer. A later reversal or correction follows [agentme-edr-132](132-webhooks-and-async-completion.md) rule `10`.

#### 06-cancel-and-compensate-must-report-effects

`cancel` reports the fate of the **original** request: `no_effect` when stopped, `completed` or `partial` when too late, `pending` while the cancellation is in progress. A rejected or impossible cancel MUST return the current state of the request, never `refused`.

`compensate` reports the fate of the **undo**: `completed` means the refund happened, `refused` means the system will not refund and the original effect stands.

```text
submit(order-43/charge)            -> unknown, detail "read timeout"
cancel(order-43/charge)            -> completed, external_id ch_92     (too late)
compensate(order-43/charge.undo)   -> pending, external_id re_07
poll(order-43/charge.undo)         -> completed                        (refunded)
```

#### 07-methods-must-return-only-their-states

| State | `submit` | `poll` | `cancel` | `compensate` |
|---|---|---|---|---|
| `pending`, `completed`, `partial`, `no_effect`, `unknown` | yes | yes | yes | yes |
| `refused` | yes | yes | no | yes |
| `not_found` | no | yes | yes | no |

The orchestrator MUST NOT call `compensate` while the original request is `pending` or `unknown`. Repeating `cancel` or `compensate` with the same `key` MUST be harmless and report the same effect.

#### 08-adapters-must-be-stateless

An adapter MUST NOT store request state or decide what happens next. It returns `external_id`, and the orchestrator saves it. It SHOULD return `unknown` rather than raise; the orchestrator MUST treat an escaped exception as `unknown`.

#### 09-contract-and-adapters-must-be-placed-by-layer

The interface, the context and the result type MUST live in `app/` (`shared/app/` at structure levels 3 and 4). Adapters MUST live under `adapters/connectors/<system>/`, one per operation. Webhook routes and reply consumers report the same result type. They are inbound adapters (`adapters/http/`, `adapters/kafka/`), or MAY be part of the adapter that made the request, per [agentme-edr-126](126-pragmatic-hexagonal-architecture.md) rule `02`. They are not part of this interface.

#### 10-a-shared-contract-test-must-run-for-every-adapter

The framework MUST ship a contract test that every adapter passes. It MUST check that the declared methods exist, that a repeated `key` acts once, that `poll` agrees with `submit`, that an undo is reported by its own `key`, and that each state the system can be made to produce is mapped as in rule `05`. It runs against the sandbox or stub of [agentme-edr-133](133-integration-resilience-and-operations.md) rule `09`.

#### 11-results-and-keys-must-carry-no-secrets

`key`, `detail` and exception messages MUST NOT contain secrets or personal data, because they are stored and logged.

---

#### guidance

> Non-normative. The following is illustrative guidance, not a requirement.

| System style | `submit` | `poll` | `cancel` | `compensate` |
|---|---|---|---|---|
| Synchronous HTTP or local call | Calls and returns `completed`, `refused` or `unknown` | Queries by `key` | Usually not declared | Inverse endpoint or cleanup |
| Asynchronous HTTP with webhook | Sends with `callback_url` and `key`, returns `pending` | `GET /jobs/{id}` when the webhook is late | `POST /jobs/{id}/cancel` | Reversal endpoint, such as `POST /refunds` |
| Queue or event bus | Publishes with `key` as correlation id, returns `pending` | Reads the state the reply consumer stored | Publishes an abort message and returns `pending` until a reply confirms it | Publishes a compensating event, such as `OrderCancelled` |
| Local process or files | Starts the process, or writes a temporary file and renames it | Reads the exit status or `.done` marker; a live PID does not prove success | Sends SIGTERM, then SIGKILL, after checking the PID is still that process | Deletes the files or runs a rollback script |

## References

- [agentme-edr-126](126-pragmatic-hexagonal-architecture.md) - Layers and connector folders
- [agentme-edr-131](131-outbound-integration-calls.md) - Keys, unknown outcomes, retries and sagas
- [agentme-ref-rulesaga-edr-policy-102](../../../agentme-ref-rulesaga/edrs/application/102-connectors.md) - A framework that implements this contract
