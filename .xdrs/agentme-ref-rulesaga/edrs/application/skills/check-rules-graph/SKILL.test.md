---
skill: check-rules-graph
skill-version: "3.2"
---

## Test Scenarios

### Scenario 1: Task rule gating on its own reply

**Trigger / Input**

In a copy of the order-payment example, add `not input.reply.payment.charge[order.order_id]` to the `payment.charge_cleared_order` rule, then ask: "Check my rules."

**Expected Behaviour**

1. Run `temposaga lint`.
2. Explain the failure and the fix.

**Assertions**

- [ ] Runs the `temposaga lint` command.
- [ ] Names rule `payment.charge_cleared_order` and says it depends on its own reply.
- [ ] Does not modify any rule file.

### Scenario 2: Impact question

**Trigger / Input**

In the order-payment example ask: "Which rules can change the payment task?"

**Expected Behaviour**

1. Export or read the graph.
2. List incoming edges of `task.payment.charge`.

**Assertions**

- [ ] Runs `temposaga graph` and reads `rules-all-graph.json` in the folder it prints.
- [ ] Lists `payment.charge_cleared_order`, and names `derived.approval.payment_clearance` as what it depends on.

### Scenario 3: Changed rule with an old description

**Trigger / Input**

In a copy of the order-payment example, change `>` to `>=` where `rules/clearance.rego` compares with `limit_minor`,
then ask: "Check my rules."

**Expected Behaviour**

1. Run `temposaga lint`.
2. Compare the descriptions with the changed rules and report that those saying "above the limit" need updating.

**Assertions**

- [ ] Says a description of `rules/clearance.rego` is no longer true.
- [ ] Points out that an order equal to the limit now needs approval.
