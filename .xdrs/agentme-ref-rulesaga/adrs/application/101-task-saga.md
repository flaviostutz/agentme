---
name: agentme-ref-rulesaga-adr-policy-101-task-saga
description: Task saga for external actions - one live instance, cancel and compensate retired work, evidence-based state, lifecycle and issue facts. Use when designing tasks, connectors, reversal of payments or any side effect.
apply-to: Stateful rules engine external actions
valid-from: 2026-12-29
---

# agentme-ref-rulesaga-adr-policy-101: Task saga

## Context and Problem Statement

Facts change after money moved or a person worked. Calls time out, replies arrive late or twice, and rules are replaced mid-session.

How do external actions stay consistent with what the rules currently need?

## Decision Outcome

**Rules state only what is needed now; a generic engine saga makes the outside world match it.** Integrity is preferred over speed and reuse.

### Details

```text
wanted -> submitted -> done
retired, never sent ............................ settled
retired, outcome unknown -> cancel, poll ....... settled, or compensate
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

A retired instance MUST be cancelled, proven not to have happened, or compensated. Late evidence of success MUST reopen a settled instance while its session is open. An effect reported both as done and as failed MUST be confirmed by a poll before it is compensated. Its reply MUST be hidden from rules. An effect counts as soon as any answer shows it, even when its reply fails validation: the reply is not used, but the effect is still compensated.

#### 05-compensation-must-come-from-the-catalog

The engine MUST drive cancel and compensation from the task contract. Rules MUST NOT be required for it and MUST NOT block it. Cleanup MUST be shown in `lifecycle.<domain>` items keyed `task.<aggregate>.<name>:<instance>` with status `pending`, removed when settled.

#### 06-dependents-must-unwind-first

A task type MUST NOT be compensated while a retired task type that depends on it is unsettled and holds its undo. Irreversible and read only dependents never hold.

| Term | Meaning, when a charge leads to loyalty points |
|---|---|
| prerequisite (upstream) | the task that is needed: the charge |
| dependent (downstream) | the task that needs it: the points |
| undo | cancel or compensate |
| hold | delay an undo without deciding whether it happens |

A task type MAY set `allows_upstream_undo_first=True` (default `False`), so that its prerequisites are undone without waiting for it. The flag MUST NOT start or prevent any undo. Its effect may then still exist after its prerequisites are undone, for as long as its own undo fails, so it MUST be set only where the business accepts that state.

**Where to set it.** On the dependent, the task whose effect may be left behind, never on the task whose undo is urgent:

```python
# loyalty/tasks.py - refunding the charge and releasing the stock must not wait for the points
TaskType("task.loyalty.grant", effect="mutating", allows_upstream_undo_first=True, ...)
```

**What it changes.** Reserve stock leads to charge, which leads to both ship and points. The order is flagged as fraud, the fact that cleared it disappears, and all four tasks are no longer wanted. The loyalty system refuses to remove the points:

| Step | Ship | Charge | Stock | Points, flag `False` | Points, flag `True` |
|---|---|---|---|---|---|
| 1 | cancel sent | waits for ship | waits | removal sent | removal sent |
| 2 | cancelled | refund sent if `True`, else waits | waits | refused, `issue` | refused, `issue` |
| 3 | - | refunded if `True` | release sent if `True` | everything upstream waits for an operator | still open, `issue` stays |

- The flag on points frees only the wait for points: the refund still waits for the shipment.
- A flag on charge would instead stop the stock release from waiting for the refund; it would not speed up the refund.
- The same applies while the outcome of the points request is unknown: with `False` the refund waits until it is known.
- After a goal, an operator who tries to undo the charge while the points exist is refused and told to undo the points first, unless points set the flag. Undoing the points never undoes the charge.
- A replaced task still waits for its own previous instance to settle, whatever the flag says.

**What holds.** Waiting is by task type across the whole session, not by item: an unsettled points task of one item holds the charge of every item. Every prerequisite counts, also indirect ones: points hold both charge and stock.

| Set it | Example |
|---|---|
| yes, the leftover is harmless or settled elsewhere | loyalty points, a marketing enrolment, a statistics record |
| no, the leftover contradicts the upstream undo | a shipment of goods about to be refunded, a licence that stays active, a payout funded by the charge |
| no effect | `read_only` and `irreversible` tasks, which never hold |

 A task type depends on every task whose reply leads to its rule. Lint MUST derive this from the rules, refuse cycles, and record it in `manifest.json`; each instance MUST keep what applied while it was wanted.

#### 07-limits-must-be-explicit

An irreversible effect MUST declare a correction or require human approval before repeating. A request that was never sent, or that failed, is not a repetition. An effect past its commit point (delivered, settlement closed) MUST be kept and raise an `issue`. A declared dispatch delay MAY hold mutating tasks so quick corrections replace unsent ones.

#### 08-unknown-outcomes-must-be-verified

At most one call MAY run per task instance, and nothing new MAY be decided about an instance while its call runs. Calls of different instances SHOULD run in parallel, so that one slow party does not delay the others. After a timeout the engine MUST poll; it MUST NOT blindly resend unless the provider guarantees idempotency for the instance id. A `read_only` task type without a status query is invoked again with the same key, with backoff, at most `max_sends` times, then waits for an operator. A call that no worker took, tried once, counts as not sent. "Not found" counts only after the declared visibility delay, measured from the end of the call. A cancel MUST report the fate of the request: not applied when stopped, applied when too late. A cancel or compensation call that got lost MUST be repeated once a status query shows it had no effect.

A party that confirmed a call and then does not know it MUST NOT get the call again without approval by an operator. The same holds after a declared number of sends that never arrived. An answer MUST be compared only with answers given after the latest send.

A `partial` answer means that part of the effect happened and no more will. For a wanted instance the engine MUST record it, hide its reply from rules and raise an `issue`; it MUST NOT send again until an operator approves (accepts the part, so rules get the reply) or undoes it. For a retired instance the engine MUST compensate it. A `partial` compensation MUST raise an `issue`.

#### 09-instance-ids-must-be-reproducible

An instance id MUST derive from session, first event, task type, item, generation and a hash of its parameters, so that one key never stands for two requests, and so that a replay or restore produces the same idempotency key and a reused business id does not. A new case under a session id that already completed MUST be rejected.

#### 10-anomalies-must-become-issues

Failures, refusals, invalid, duplicate, changed or unknown replies, answers that contradict each other in any order, and an effect that belongs to an earlier instance MUST raise an `issue` item holding all events. Call errors clear when the outcome is settled; anomalies require an operator. Each item MUST show the idempotency key, the party's reference and its latest answers with time and message. Messages MUST NOT hold personal data. The same anomaly MUST be recorded once, and stored evidence and anomalies MUST be bounded per instance. A late success that the engine compensates by itself is not an anomaly; a success after an operator settlement and an undo of a wanted effect are.

#### 11-operators-must-be-able-to-settle

An operator MUST be able to approve a compensation and to settle a stuck instance with recorded evidence and identity. Pause, retry and stops are defined in [agentme-ref-rulesaga-edr-policy-402](../../edrs/operations/402-operator.md). After a goal, this includes a kept task that never answers. Resolving a failed wanted task MUST retire it, so rules can ask again. A wanted task whose party took back or changed its answer MAY be settled for the same purpose. Every state that waits MUST have an operator action or a time limit that ends it. Repeating an approval MUST be harmless.

#### 12-lost-and-wrong-knowledge-must-be-comparable

Where a party can list its effects, the lists MUST be comparable with the sessions by idempotency key, and each difference MUST be handled like a reply. An effect of a session that its state no longer holds MUST be taken up again, compensated, and its key MUST NOT be reused. A party without a list MUST be reported as not compared.

#### 13-loops-must-be-stopped

Rules can want a task only while it has no result, which would request and compensate it forever. The engine MUST stop creating sends for an item after a declared number of instances a day without any new input, and raise an `issue` that an operator can approve.

## References

- [agentme-ref-rulesaga-adr-policy-102](102-evaluation.md) - When instances are retired
- [agentme-ref-rulesaga-edr-policy-102](../../edrs/application/102-connectors.md) - Connector implementation
