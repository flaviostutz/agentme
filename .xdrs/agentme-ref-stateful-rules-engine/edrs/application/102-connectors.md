---
name: agentme-ref-stateful-rules-engine-edr-policy-102-connectors
description: Connector contract for external tasks, normalized outcomes, overrides, inbound webhooks and API events, and session queries. Use when integrating an external party or building the API of a rules engine.
apply-to: Stateful rules engine integrations and APIs
valid-from: 2026-12-29
---

# agentme-ref-stateful-rules-engine-edr-policy-102: Connectors, ingest and query

## Context and Problem Statement

Each external party has its own API, but cancel, retry and compensation logic must be identical and tested once.

What does a project implement to integrate a party and expose a session?

## Decision Outcome

**A project implements a stateless connector (`invoke` plus the operations its task type declares); the engine owns the lifecycle.**

### Details

```python
class Connector(Protocol):
    async def invoke(self, ctx: Context) -> Outcome: ...
    # as declared by the task type
    async def status(self, ctx: Context) -> Outcome: ...
    async def cancel(self, ctx: Context) -> Outcome: ...
    async def compensate(self, ctx: Context) -> Outcome: ...
```

#### 01-connectors-must-be-stateless

A connector MUST NOT read session state or decide what happens next. It receives a context and returns an outcome: `accepted`, `applied`, `not_applied`, `not_found`, `refused` or `unknown`. It SHOULD add the party's own code or message as `detail`, without personal data. A decline that the party may still turn into a success is `accepted`, because a failure followed by a success is reported as a contradiction.

#### 02-calls-must-use-the-instance-id

Every mutating call MUST send `ctx.key` as the idempotency key. Any exception MUST become `unknown`, and its type and message MUST be
recorded and shown in a `call_failed` issue until the party gives a later answer. Exception messages MUST NOT carry
secrets or personal data, because they are stored with the session. The runtime MUST NOT retry a call that changes
something unless its task type declares `idempotent=True`, which MUST be set only when the party never acts twice on one key.

#### 03-overrides-must-keep-invariants

Projects MAY override timing, approval of compensation and the undo behaviour of a connector. A task type MAY replace the step function only if it passes the invariant test kit of [agentme-ref-stateful-rules-engine-edr-policy-501](../governance/501-testing.md). A new or changed connector MUST pass the connector test kit, for invocations and for cancel and compensation, against the provider's sandbox.

Where the party can list its effects, the connector SHOULD implement `list_effects(since)`: every call since that time with its idempotency key and whether it stands, is pending, failed or was undone.

#### 04-inbound-events-must-be-authenticated

Webhooks MUST be signed over timestamp and body, rejected outside a short time window and carry a per-instance reply token. Each event MUST have a unique id, the same for a redelivery. Ingest MUST return an error until the runtime accepted the event. A status query that repeats the last answer MUST NOT be processed as an event.

#### 05-queries-must-read-session-state

Session facts and "why does this task exist" MUST be derived from session state by one set of read functions used by every interface. With Temporal alone, cross-session search is limited to the labels of [agentme-ref-stateful-rules-engine-edr-policy-402](../operations/402-operator.md) and to reading sessions one by one. A read projection database is REQUIRED for fact search or audit beyond retention.

#### 06-privileged-actions-must-be-authorized

The application that mounts the API MUST require authentication for every route and a role per action, and MUST pass the actor, which is recorded with each change.

#### 07-external-calls-must-be-fair

Connectors MUST apply per-provider rate limits and a circuit breaker, per [agentme-edr-129](../../../agentme/edrs/application/129-external-request-fair-use.md).

#### 08-llm-connectors-must-follow-ai-standards

A connector that calls a model or an agent workflow MUST follow [agentme-edr-141](../../../agentme/edrs/application/141-ai-llm-development-standards.md) and [agentme-edr-142](../../../agentme/edrs/application/142-ai-agents-development-standards.md).

#### 09-inbound-content-must-be-bounded

Everything that enters a session MUST be limited in size and be storable as UTF-8 text. A party's report MUST be trimmed and cleaned, never refused. A request of a person or source system that breaks a limit MUST be refused with a reason. A party's reference over 400 characters MUST be shortened so that different ones stay different, and MUST raise an issue with up to 5,000 characters of the original, because the connector only receives the short one. Rejected messages MUST be capped, counting the rest; reports about unknown tasks MUST NOT be dropped by that cap. A session whose recorded history leaves no room for its waiting events MUST refuse further inputs, so that the source sends them again; a party's report MUST NOT be refused for this.

#### 10-task-types-must-declare-mode-and-operations

Every task type MUST declare `mode`: `sync` when `invoke` answers with the result, `async` when the result comes later. A sync task answered `accepted` raises an issue.

| | `sync` | `async` |
|---|---|---|
| `read_only` | `invoke` | `invoke`; `status`, `cancel` optional |
| `mutating` | `invoke`, `status`, `compensate` | `invoke`, `status`, `compensate`; `cancel` optional |
| `irreversible` | `invoke`, `status` | `invoke`, `status`; `cancel` optional |

The connector MUST implement every operation its task type declares. A task without `status` is invoked again with the same key after an unknown outcome, so its connector MUST deduplicate by `ctx.key`.

#### 11-call-notes-must-carry-no-personal-data

`ctx.note(...)` adds lines to the log of a call, which is kept in the history and written to the logger. A connector SHOULD note what an operator needs to find the call at the party, and MUST NOT note personal data, secrets, parameters or replies.

## References

- [agentme-ref-stateful-rules-engine-adr-policy-101](../../adrs/application/101-task-saga.md) - Task saga
- [agentme-edr-124](../../../agentme/edrs/application/124-secrets-management.md) - Connector credentials
