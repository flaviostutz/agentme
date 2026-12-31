---
name: agentme-edr-policy-133-integration-resilience-and-operations
description: Rules for keeping external integrations healthy in production - circuit breakers, concurrency and rate limits, degraded behaviour, kill switches, dead letters, reconciliation, manual resolution, security, contract changes, testing, observability and ownership. Use when building, reviewing or operating an integration.
apply-to: Production-grade systems that integrate with external systems. Skills, prototypes and throwaway code are exempt.
valid-from: 2026-12-31
---

# agentme-edr-policy-133: Integration resilience and operations

## Context and Problem Statement

A correct call path still fails in production: providers go down, limits are hit, contracts change, events are lost and nobody notices.

Question: What must surround an external integration so it stays healthy in production?

## Decision Outcome

**Each provider is contained, monitored, reconciled and owned, so that its failures stay local, visible and recoverable.**

Calls and retry profiles are in [agentme-edr-131](131-outbound-integration-calls.md); webhooks are in [agentme-edr-132](132-webhooks-and-async-completion.md). The numbers below are defaults; an override MUST record its reason.

### Details

#### 01-each-provider-must-have-a-circuit-breaker

Calls to a provider MUST pass a circuit breaker: it opens at 50% failures over at least 20 calls in 60 s, stays open 30 s, then allows 1 probe. Business rejections MUST NOT count as failures. While open, calls MUST fail fast or be queued, without using up attempts.

#### 02-load-on-a-provider-must-be-bounded

Each provider MUST have its own concurrency limit (10 calls in flight per instance) and its own connection pool, so a slow one cannot starve the others. The provider's rate limits and quotas MUST be respected across all instances. Queues MUST be bounded and MUST reject or delay new work when full.

#### 03-degraded-behaviour-must-be-declared

For each provider, the system MUST declare what happens when it is down: what the user sees, what is queued, what is refused and which fallback exists. Each provider MUST have a kill switch that stops calls without a deployment. Health reporting follows [agentme-edr-401](../operations/401-service-health-check-endpoint.md).

#### 04-failed-work-must-be-kept-and-replayable

Events and operations that cannot be processed MUST go to a dead-letter store with the reason, raise an alert and be replayable without duplicating effects. They MUST NOT be silently discarded.

#### 05-state-must-be-reconciled-with-the-provider

Where the provider can list its records or effects, they MUST be compared with local operations by idempotency key or reference, daily. Each difference MUST be fixed or raised to an operator. Where the provider cannot list, the gap MUST be documented.

#### 06-stuck-operations-must-be-resolvable

An operator MUST be able to view, retry and settle any stuck operation, with evidence and identity recorded. Every waiting state MUST end by a time limit or an operator action.

#### 07-access-and-data-must-be-minimal

Each system MUST use its own credentials per provider and environment, with the least privilege, stored and rotated per [agentme-edr-124](124-secrets-management.md). Only the personal data the operation needs MUST be sent, per [agentme-edr-162](162-personal-data-handling-in-code.md). Logs and error messages MUST NOT contain secrets or personal data.

#### 08-contract-changes-must-be-tolerated

The provider API version MUST be pinned where the provider allows it. Responses MUST be validated for the fields used, ignoring extra fields, and an unknown status MUST be treated as not final. Deprecation notices MUST have an owner and a date to act by.

#### 09-failure-paths-must-be-tested

Each connector MUST be tested against the provider's sandbox or a contract-checked stub. Tests MUST cover timeout after the change was applied, rate limiting, provider outage, unknown status and, for events, the cases of [agentme-edr-132](132-webhooks-and-async-completion.md). Unit tests follow [agentme-edr-122](122-unit-test-requirements.md); resilience tests follow [agentme-edr-306](../platform/306-performance-testing.md). Tests MUST NOT change production data at the provider.

#### 10-integrations-must-be-observable

Every operation MUST carry a correlation id through logs, traces, calls and events. Per provider and operation, the system MUST measure:

- call rate, error rate and latency
- retries and circuit breaker state
- pending operations and the age of the oldest
- queue and dead-letter sizes, and reconciliation differences

Alerts MUST cover an open circuit, an operation past its maximum age, new dead letters and reconciliation differences.

#### 11-every-provider-must-have-an-owner

The project MUST keep an inventory with one entry per provider: owner, purpose, operations and effects, limits, idempotency key window, SLA, support contact, degraded behaviour and runbook.

| Field | Example |
|---|---|
| Owner | payments team |
| Limits | 100 requests per second |
| Key window | 24 h |
| Degraded behaviour | charges queued, checkout shows "processing" |

## References

- [agentme-edr-129](129-external-request-fair-use.md) - Request caps for agent skills, not for applications
