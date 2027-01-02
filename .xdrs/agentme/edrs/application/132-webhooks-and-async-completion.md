---
name: agentme-edr-policy-132-webhooks-and-async-completion
description: Rules for receiving webhooks and callbacks, waiting for asynchronous completion with fallback polling, and sending webhooks - signatures, replay window, queue-first ingest, deduplication, ordering, correlation and pending age. Use when receiving or sending webhooks or tracking a long-running external job.
apply-to: Production-grade systems that receive or send webhooks or await asynchronous results. Skills, prototypes and throwaway code are exempt.
valid-from: 2026-12-31
---

# agentme-edr-policy-132: Webhooks and async completion

## Context and Problem Statement

Webhooks arrive late, twice, out of order, forged or never. A system that trusts them corrupts its state or waits forever.

Question: How must an application learn the result of asynchronous external work, and notify others?

## Decision Outcome

**Treat a webhook as an authenticated but unreliable trigger: store it first, process it idempotently, and always have a second way to learn the result.**

Calls, retry profiles and idempotency are in [agentme-edr-131](131-outbound-integration-calls.md).

### Details

#### 01-inbound-events-must-be-authenticated

Every webhook MUST be verified before use: a signature over timestamp and raw body, rejected outside a time window (default 5 minutes). Signing secrets MUST support rotation with two valid secrets. A size limit MUST apply. When a provider cannot sign, the event MUST only trigger a status query.

#### 02-ingest-must-persist-then-acknowledge

The handler MUST only verify, durably store the event and answer success, within 5 s. Business logic and external calls MUST run afterwards. It MUST answer an error when the event was not stored, so the provider resends. Stored payloads follow [agentme-edr-162](162-personal-data-handling-in-code.md).

#### 03-events-must-be-deduplicated

Processing MUST be idempotent per event id, kept for 7 days or the provider's retry window, whichever is longer. A provider without event ids MUST be deduplicated by a hash of the raw body.

#### 04-order-must-not-be-assumed

A late, repeated or out-of-order event MUST NOT move an operation back from a final state. A real later change follows rule `10`. When order matters or the payload is partial, the current state MUST be fetched from the provider before acting. When a status query contradicts a webhook, the query wins.

The fetched state can be slightly stale and hides intermediate states. When every transition matters, events MUST also be stored and ordered by the provider's sequence or version.

#### 05-events-must-be-translated-at-the-boundary

Provider payloads MUST be translated into internal events in an adapter, the inbound one or the connector that made the request, per [agentme-edr-126](126-pragmatic-hexagonal-architecture.md). Unknown fields MUST be ignored; unknown event types MUST be stored and logged.

#### 06-every-event-must-be-correlated

Every asynchronous operation MUST carry a correlation token or saved job id that leads back to it. An event for an unknown operation MUST be kept and retried, because it can arrive before the job id is saved, and then dead-lettered. It MUST NOT be dropped.

#### 07-every-awaited-callback-must-have-fallback-polling

A webhook MUST NOT be the only way to learn a result. When the provider offers a status query, the operation MUST also be polled with the `polling` profile of [agentme-edr-131](131-outbound-integration-calls.md), and polling MUST stop at a final state. Without a status query, reconciliation per [agentme-edr-133](133-integration-resilience-and-operations.md) is required.

#### 08-every-pending-state-must-have-a-maximum-age

Every asynchronous operation MUST declare how long it may stay pending (24 h when not declared). Past that age it MUST fail or go to an operator, and MUST raise an alert. A result arriving later MUST still be processed.

#### 09-sent-webhooks-must-be-reliable-and-safe

Webhooks our systems send MUST:

- be signed over timestamp and body, carrying a unique event id that stays the same on redelivery
- be retried with the `delivery` profile, then kept as dead letters that can be replayed
- come from an outbox, per [agentme-edr-131](131-outbound-integration-calls.md)
- go only to validated `https` URLs that do not resolve to internal or local addresses, checked at send time, without following redirects
- carry the minimum data; consumers fetch the rest

[Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md) SHOULD be followed for headers and signing.

#### 10-later-changes-must-be-recorded

A final state can stop being true: a returned transfer, a chargeback, a refund made at the provider, a corrected result, or a success after a reported failure. Such a change MUST NOT be dropped or overwrite the earlier record. It MUST be:

- stored as a new record linked to the operation, with the provider's reference and time
- confirmed with a status query when the provider offers one
- applied to the current state and passed to the business logic that used the earlier result
- raised to an operator when no declared handling exists for it

Processing and reconciliation ([agentme-edr-133](133-integration-resilience-and-operations.md) rule `05`) MUST NOT skip an operation because it is final.

### Examples

Bank transfer awaiting completion:

```text
0s      POST /transfers -> 202, job id saved
30s     poll: pending   (then 1m30s, 3m30s, 7m30s, 15m30s, then every 15 min)
2h10m   webhook "completed" -> verified, stored, GET /transfers/{id}, done, polling stops
72h     declared maximum age: still pending -> operator
```

The bank returns a completed transfer 3 days later: the completion stays, a linked return is stored and the order is no longer paid.

### Testing

Ingest and processing MUST have tests for a bad signature, an old timestamp, a duplicate, out-of-order events, an event for an unknown operation, a reversal after a final state and a webhook that never arrives.

## References

- [agentme-edr-133](133-integration-resilience-and-operations.md) - Dead letters, reconciliation and alerts
