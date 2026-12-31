---
name: agentme-edr-policy-131-outbound-integration-calls
description: Rules for calling external systems - sync vs async, effect classes, outbox, idempotency keys, unknown outcomes, timeouts, retry and backoff profiles, durable workflows and sagas. Use when designing, implementing or reviewing any call from an application to an external API or service.
apply-to: Production-grade systems that call external systems. Skills, prototypes and throwaway code are exempt.
valid-from: 2026-12-31
---

# agentme-edr-policy-131: Outbound integration calls

## Context and Problem Statement

External systems are slow, fail halfway and answer ambiguously. Careless calls duplicate charges, lose work and leave state that disagrees with the provider.

Question: How must an application call an external system and change state in it?

## Decision Outcome

**Isolate each external system behind a connector, record intent before acting, and never assume the outcome of a call that did not answer.**

Webhooks and waiting for completion are in [agentme-edr-132](132-webhooks-and-async-completion.md). Protection and operation are in [agentme-edr-133](133-integration-resilience-and-operations.md). Agent skills that reach external systems follow [agentme-edr-127](127-external-system-adapter-skills.md) instead.

An **operation** is one intended effect, such as one charge. An **attempt** is one call made for it.

### Details

#### 01-external-systems-must-be-isolated-in-connectors

Each external system MUST be called only from its own connector in `adapters/connectors/`, per [agentme-edr-126](126-pragmatic-hexagonal-architecture.md). Provider schemas, status codes and error types MUST be translated there into internal types and MUST NOT reach application code.

#### 02-operations-must-declare-their-effect

Every operation MUST be declared `read-only`, `mutating` (can be undone) or `irreversible` (cannot be undone, such as sending an SMS).

#### 03-sync-or-async-must-follow-answer-time

A call MAY be synchronous when the provider normally answers within 2 s. Slower work MUST be asynchronous: the provider answers with an acceptance and a job id, which MUST be saved at once.

#### 04-intent-must-be-saved-before-sending

Before a mutating or irreversible call, the operation, its parameters and its idempotency key MUST be durably saved. When a local database change causes an external message, both MUST be written in one transaction (transactional outbox) and sent by a worker.

#### 05-one-idempotency-key-per-operation

Every mutating or irreversible call MUST send an idempotency key when the provider supports one. The key MUST be derived from or stored with the operation, and reused by every attempt. A change of parameters is a new operation with a new key.

Providers expire keys (Stripe, after at least 24 h). A key MUST NOT be resent after the provider's window; status MUST be checked and an operator decides.

#### 06-unknown-outcomes-must-be-verified

After a timeout, a lost connection, a 500, 502 or 504 on a change, or an unreadable answer, the caller MUST NOT assume failure. It MUST either resend with the same key inside the key window, or query the provider's status and resend only when the operation is not found. With neither idempotency nor a status query, it MUST NOT resend and MUST hand the operation to an operator.

```text
recorded -> sent -> completed
                 -> partial
                 -> refused (final, never retried)
                 -> pending -> completed | partial | no_effect | max age -> operator
                 -> unknown -> status check -> found | not_found: resend same key | operator
```

The states are defined in [agentme-edr-134](134-adapter-lifecycle-contract.md) rule `05`, which also sets the interface of interchangeable adapters.

#### 07-every-call-must-have-timeouts

Every call MUST set a connect timeout (default 5 s), a per-attempt timeout and a total budget across attempts, taken from the retry profile. When the caller has a deadline, the budget MUST NOT exceed what is left of it.

#### 08-only-transient-errors-may-be-retried

Only these MAY be retried: connection errors, timeouts, 408, 429, 502, 503 and 504, plus 500 for idempotent calls, and the equivalent codes of other protocols. A change without idempotency MUST NOT be retried blindly: unless the error proves nothing was sent, it follows rule 06 before any resend. Other rejections MUST NOT be retried.

#### 09-one-layer-must-own-retries

Exactly one layer (SDK, HTTP client, job runner or workflow engine) MUST retry a call. Retries in the other layers MUST be turned off.

#### 10-retries-must-follow-a-declared-profile

Every operation MUST declare a retry profile. These are the defaults; an override MUST record its reason.

| Profile | Used when | First wait | Factor | Max wait | Attempts | Per attempt | Budget |
|---|---|---|---|---|---|---|---|
| `in-request` | a caller is waiting | 200 ms | 2 | 2 s | 3 | 10 s | 30 s |
| `background` | a worker calls, nobody waits | 1 s | 2 | 60 s | 8 | 30 s | 6 min |
| `recovery` | the profiles above gave up | 5 min | 2 | 1 h | 10 | 30 s | 8 h |
| `polling` | awaiting completion | 30 s | 2 | 15 min | until max age | 10 s | max pending age |
| `delivery` | sending our own webhooks | 30 s | 2 | 1 h | 30 | 20 s | 24 h |

- Each wait MUST be random between zero and the computed wait (full jitter), except `polling`, which varies by 20% either way.
- `Retry-After` MUST replace the computed wait. When it exceeds the remaining budget, the operation moves to the next step.
- `recovery` MUST follow rule 06 before each resend. When it is exhausted, an operator takes over.
- Attempts that run out of budget MUST stop, even with attempts left.

#### 11-durable-execution-must-match-complexity

A durable workflow engine (such as Temporal or Restate) MUST be used when an operation has several dependent external changes, needs undo, or waits beyond one request or process lifetime for a result that drives further steps. Otherwise an outbox and a worker are enough.

#### 12-multi-system-changes-must-use-compensation

Changes across systems MUST NOT be treated as atomic. They MUST run as a saga: each step records its result and declares how to undo it, or that it cannot be undone. Irreversible steps SHOULD come last. A rules engine follows [agentme-ref-rulesaga-adr-policy-101](../../../agentme-ref-rulesaga/adrs/application/101-task-saga.md).

#### 13-other-integration-styles

This policy covers request and response. Two other styles MAY be chosen; no rules are defined for them yet:

| Style | Choose it when |
|---|---|
| Event streams (Kafka, Kinesis) | High-volume ordered events, several consumers or replay |
| Data sync (incremental pull, batch files) | Bulk reads, copies of provider data, or a provider that offers only files |

### Examples

Card charge with `in-request`, first answer lost:

```text
0.0s   POST /charges key=ord-42-1  -> no answer
10.0s  attempt timeout, outcome unknown
10.2s  POST /charges key=ord-42-1  -> the original charge, no second charge
```

SMS with no idempotency and no status query: `POST /sms` times out, is not resent, and goes to an operator.

## References

- [agentme-edr-123](123-error-handling.md) - Error handling
- [IETF Idempotency-Key header (Internet-Draft)](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/) - Header for idempotent requests
- [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests) - Example of key expiry
