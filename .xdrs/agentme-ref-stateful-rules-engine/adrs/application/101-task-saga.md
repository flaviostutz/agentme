---
name: agentme-ref-stateful-rules-engine-adr-policy-101-task-saga
description: Task saga for external actions - one live instance, cancel and compensate retired work, evidence-based state, lifecycle and issue facts. Use when designing tasks, connectors, reversal of payments or any side effect.
apply-to: Stateful rules engine external actions
valid-from: 2026-12-29
---

# agentme-ref-stateful-rules-engine-adr-policy-101: Task saga

## Context and Problem Statement

Facts change after money moved or a person worked. Calls time out, replies arrive late or twice, and rules are replaced mid-session.

How do external actions stay consistent with what the rules currently need?

## Decision Outcome

**Rules state only what is needed now; a generic engine saga makes the outside world match it.** Integrity is preferred over speed and reuse.

### Details

```text
wanted -> requested -> done
retired, never sent ............................ settled
retired, outcome unknown -> cancel, status ..... settled, or compensate
retired, effect happened -> compensate ......... settled
refused or stuck -> issue and human resolution
```

#### 01-one-live-instance

Per task type and item, only one instance MAY act on the outside world. A replacement MUST NOT be sent until the previous instance is settled.

#### 02-instances-must-be-immutable

A change in key facts or in need MUST retire the instance. It MUST NOT be edited or revived, and its reply MUST NOT be reused.

#### 03-state-must-come-from-evidence

Instance state MUST be derived from the set of recorded, de-duplicated evidence, so that arrival order does not change the result. Evidence that a request is about to be sent MUST be saved before sending it.

#### 04-retired-instances-must-reach-zero-effect

A retired instance MUST be cancelled, proven not to have happened, or compensated. Late evidence of success MUST reopen a settled instance. An effect reported both as done and as failed MUST be confirmed by a status query before it is compensated. Its reply MUST be hidden from rules. An effect counts as soon as any answer shows it, even when its reply fails validation: the reply is not used, but the effect is still compensated.

#### 05-compensation-must-come-from-the-catalog

The engine MUST drive cancel and compensation from the task contract. Rules MUST NOT be required for it and MUST NOT block it. Cleanup MUST be shown in `lifecycle.<domain>` items keyed `task.<domain>:<instance>` with status `pending`, removed when settled.

#### 06-dependents-must-unwind-first

A task type MUST NOT be compensated while a retired task type that depends on it is unsettled. Irreversible dependents do not block. Circular or unknown dependencies MUST be refused at startup.

#### 07-limits-must-be-explicit

An irreversible effect MUST declare a correction or require human approval before repeating. A request that was never sent, or that failed, is not a repetition. An effect past its commit point (delivered, settlement closed) MUST be kept and raise an `issue`. A declared dispatch delay MAY hold mutating tasks so quick corrections replace unsent ones.

#### 08-unknown-outcomes-must-be-verified

At most one call MAY run per task instance, and nothing new MAY be decided about an instance while its call runs. Calls of different instances SHOULD run in parallel, so that one slow party does not delay the others. After a timeout the engine MUST query status; it MUST NOT blindly resend unless the provider guarantees idempotency for the instance id. "Not found" counts only after the declared visibility delay, measured from the end of the call. A cancel MUST report the fate of the request: not applied when stopped, applied when too late. A cancel or compensation call that got lost MUST be repeated once a status query shows it had no effect.

A party that confirmed a call and then does not know it MUST NOT get the call again without approval by an operator. The same holds after a declared number of sends that never arrived. An answer MUST be compared only with answers given after the latest send.

#### 09-instance-ids-must-be-reproducible

An instance id MUST derive from session, first event, task type, item, generation and a hash of its parameters, so that one key never stands for two requests, and so that a replay or restore produces the same idempotency key and a reused business id does not. A new case under a session id that already completed MUST be rejected.

#### 10-anomalies-must-become-issues

Failures, refusals, invalid, duplicate, changed or unknown replies, answers that contradict each other in any order, and an effect that belongs to an earlier instance MUST raise an `issue` item holding all events. Call errors clear when the outcome is settled; anomalies require an operator. Each item MUST show the idempotency key, the party's reference and its latest answers with time and message. Messages MUST NOT hold personal data. The same anomaly MUST be recorded once, and stored evidence and anomalies MUST be bounded per instance. A late success that the engine compensates by itself is not an anomaly; a success after an operator settlement and an undo of a wanted effect are.

#### 11-operators-must-be-able-to-settle

An operator MUST be able to approve a compensation and to settle a stuck instance with recorded evidence and identity. After a goal, this includes a kept task that never answers. Resolving a failed wanted task MUST retire it, so rules can ask again. A wanted task whose party took back or changed its answer MAY be settled for the same purpose. Every state that waits MUST have an operator action or a time limit that ends it. Repeating an approval MUST be harmless.

#### 12-lost-and-wrong-knowledge-must-be-comparable

Where a party can list its effects, the lists MUST be comparable with the sessions by idempotency key, and each difference MUST be handled like a reply. An effect of a session that its state no longer holds MUST be taken up again, compensated, and its key MUST NOT be reused. A party without a list MUST be reported as not compared.

#### 13-loops-must-be-stopped

Rules can want a task only while it has no result, which would request and compensate it forever. The engine MUST stop creating sends for an item after a declared number of instances a day without any new input, and raise an `issue` that an operator can approve.

## References

- [agentme-ref-stateful-rules-engine-adr-policy-102](102-evaluation.md) - When instances are retired
- [agentme-ref-stateful-rules-engine-edr-policy-102](../../edrs/application/102-connectors.md) - Connector implementation
