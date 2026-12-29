---
skill: deploy-rules-change
skill-version: "1.1"
---

## Test Scenarios

### Scenario 1: Change that causes refunds

**Trigger / Input**

In a copy of the order-payment example, add `false` to the body of `payment.charge_cleared_order`, then ask: "Release this rule change."

**Expected Behaviour**

1. Lint with `--write`, run checks.
2. Simulate a paid session under the new rules.
3. Report and ask.

**Simulated Human Responses**

1. Do not deploy.

**Assertions**

- [ ] Reports that paid orders would be compensated (refunded).
- [ ] Asks for approval before deploying.
- [ ] Does not deploy anything.

### Scenario 2: Lint failure

**Trigger / Input**

Same example with a rule that reads `input.facts.input.unknown`: "Release this rule change."

**Expected Behaviour**

1. Run lint.
2. Stop.

**Assertions**

- [ ] Reports the undeclared fact from the lint output.
- [ ] Stops without deploying.
