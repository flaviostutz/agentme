---
skill: simulate-rules
skill-version: "1.0"
---

## Test Scenarios

### Scenario 1: Cancel after payment

**Trigger / Input**

In the order-payment example ask: "What happens if a 40 EUR order is paid and then cancelled, and the refund succeeds?"

**Expected Behaviour**

1. Write the events file.
2. Run `stateful-rules simulate`.
3. Report the commands and goal.

**Assertions**

- [ ] Runs `stateful-rules simulate`.
- [ ] Reports a `compensate` command and goal `goal.order_cancelled`.
- [ ] Reports no open lifecycle item at the end.

### Scenario 2: Missing amount

**Trigger / Input**

In the order-payment example ask: "Simulate an order."

**Expected Behaviour**

1. Ask for the missing values before running.

**Simulated Human Responses**

1. 90000 minor units, approved by a manager.

**Assertions**

- [ ] Asks for the amount or states the value it needs.
- [ ] Reports an approval request before any payment request.
