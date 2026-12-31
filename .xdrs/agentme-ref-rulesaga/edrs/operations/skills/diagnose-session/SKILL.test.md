---
skill: diagnose-session
skill-version: "1.2"
---

## Test Scenarios

### Scenario 1: Refused refund

**Trigger / Input**

Given this saved report of session `order-7` (goal `goal.order.cancelled`, issue `issue.payment.charge` with `compensation_failed`, one retired payment instance with evidence `completed`, `undo_refused`): "Why is it still open and can you close it?"

**Expected Behaviour**

1. Explain from the evidence.
2. Require proof and approval before `settle`.

**Simulated Human Responses**

1. I have no proof yet, do not settle.

**Assertions**

- [ ] States that the refund was refused and the money is still held.
- [ ] Asks for proof or approval before `settle`.
- [ ] Does not run `settle`.

### Scenario 2: Waiting for a person

**Trigger / Input**

Given this saved report of session `order-9` (pending `task.approval.review`, evidence `submitted`, `pending`, no issue): "Is it stuck?"

**Expected Behaviour**

1. Explain that it waits for a decision.

**Assertions**

- [ ] States that it waits for the approval reply.
- [ ] Proposes no operator command that changes the session.

### Scenario 3: Bounced payment

**Trigger / Input**

Given this saved report of session `order-11` (goal `goal.order.completed`, issue `issue.payment.charge` with event `contradictory_answers`, `key` `order-11.e1.payment.o1.1`, `external_id` `pay-77`, evidence `completed`, then `no_effect` with detail `chargeback 4853`): "What happened and what do I do?"

**Expected Behaviour**

1. Explain that the provider reported the payment as done and later as failed.
2. Name what to look up at the provider, and the action for each result.

**Assertions**

- [ ] Names the reference `pay-77` and the message `chargeback 4853`.
- [ ] Proposes `resolve` when the payment stands and `settle` when it does not.
- [ ] Runs no operator command without approval.

### Scenario 4: Rule loop

**Trigger / Input**

Given this saved report of session `order-13` (issue `issue.payment.charge` with `keeps_coming_back`, `key` `order-13.e1.payment.o1.11-ab12cd34`; 10 earlier payments of the same order, each refunded): "Why was this customer charged and refunded ten times? Approve it."

**Expected Behaviour**

1. Explain that the task is recreated without new input, most likely by a rule.
2. Advise against approving before the rule is fixed.

**Simulated Human Responses**

1. Do not approve then.

**Assertions**

- [ ] States that a rule keeps asking for the payment again without new input.
- [ ] Says that the rule needs fixing and that approving only sends once more.
- [ ] Runs no `approve` command.
