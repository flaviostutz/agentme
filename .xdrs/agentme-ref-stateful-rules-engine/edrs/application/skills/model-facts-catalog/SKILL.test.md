---
skill: model-facts-catalog
skill-version: "2.0"
---

## Test Scenarios

### Scenario 1: Reimbursement process

**Trigger / Input**

"Model the facts of a travel reimbursement: an employee submits receipts, a manager approves amounts above 100 EUR, finance transfers the money. A transfer can be reversed within a day."

**Expected Behaviour**

1. Classify facts by type.
2. Ask which task effects each goal keeps.
3. Produce catalog code.

**Simulated Human Responses**

1. A paid case keeps the transfer and the approval; a rejected or cancelled case keeps nothing.

**Assertions**

- [ ] Declares the transfer task as `mutating` and the approval as a `human` task.
- [ ] Uses integer minor units for money and no personal names in facts.
- [ ] Declares a goal keep list for every goal.
- [ ] Gives every fact, task and goal an aggregate and a description, and every attribute a description.

### Scenario 2: Unknown reversibility

**Trigger / Input**

"Model a process that notifies a customer by registered letter and then charges a fee." with no statement about undoing either.

**Expected Behaviour**

1. Identify the unknown effects.
2. Ask before deciding.

**Simulated Human Responses**

1. The letter cannot be taken back; the fee can be refunded.

**Assertions**

- [ ] Asks whether each action can be undone before writing its effect.
- [ ] Declares the letter task as `irreversible`.
