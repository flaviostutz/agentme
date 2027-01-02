---
name: simulate-rules
description: >
  Simulates a business scenario against a stateful rules ruleset without calling external parties and shows tasks, facts and stuck reasons. Use to try or debug rules.
metadata:
  author: agentme
  version: "1.6.0"
  updated: 2027-01-02
---

## Overview

Turn a scenario into events and run them through the real engine. Follows
[agentme-ref-rulesaga-edr-policy-501](../../../governance/501-testing.md).

### Inputs

#### Required
- Scenario in words or events.
- Rules folder and catalog.

#### Optional
- Expected outcome.

### Outputs

#### Contents
- Commands per step, final goal and facts that matter.

#### Changes
- An events JSON file the user can keep as a test.

### Halt Conditions
- Scenario misses a value the rules read.

### User Interaction
- Ask for missing values such as amounts or decisions.

### Runtime Requirements
- Library installed.
- `opa` on the path.

## Instructions

1. Read each aggregate's `facts.py`, `tasks.py` and `rules/*.rego` for fact and task names, value shapes, money units and the item id (the
   business id the rules put in `item`). Ask for values that change what the rules decide (amounts, statuses,
   decisions), and the data files in `<aggregate>/data/`; invent ids and say which values were assumed.
2. Write the scenario as a JSON list in `scenarios/<name>.json`. Each entry is one event, applied in order:

```json
[
  {"kind": "input", "name": "input.order.details", "value": {"order_id": "o1", "amount_minor": 100, "status": "open"}},
  {"kind": "outcome", "task": "task.payment.charge", "item": "o1", "op": "reply", "status": "completed", "output": {"payment_id": "p1"}},
  {"at": 4000}
]
```

   `op` is `submit`, `poll`, `cancel`, `compensate` or `reply`; `status` is `pending`, `completed`, `partial`,
   `no_effect`, `not_found`, `refused` or `unknown`. `at` is the time in seconds. Operator events use `kind`
   `approve`, `settle`, `resolve` or `reopen`; the first three take `task` and `item`, plus optional `actor`
   and `evidence`. A reply carries its fields in `output`.

3. Run `temposaga simulate --catalog <app>.models:MODELS --rules <app> --events <file>`. Data files of the
   application are read; add `--data <module:attribute>` for data it fetches or to try other values, and say which were used. When it asks for a build,
   run `temposaga build` with the same `--catalog` and `--rules` first and say that it rewrote `manifest.json`.
4. Report, in under 200 words, the commands of each step, the goal, open `lifecycle` and `issue` items and
   `stuck` reasons. The output has `steps`, `facts` (with `facts.lifecycle` and `facts.issue`), `completed` and
   `stuck`, and `rule_metrics`: the counters the rules want added, keyed `name{key=value}`. A saved scenario MAY expect
   them under `expect.metrics`, per [agentme-ref-rulesaga-edr-policy-103](../../103-system-tasks.md). A case with a goal stays `completed: false` until late event windows close: add `{"at": <later>}` to
   see it complete. Take every value from the command output; never work out rule results yourself. Give the path
   of the scenario file so it can be kept as a test.
5. When the result differs from the expectation, find the rule in the graph and suggest a fix.

## Examples

- "What happens if the customer cancels after paying?" simulates it and shows the refund command.
- "Does an order above the limit get charged before approval?" simulates and checks the commands.

## Edge Cases

- Errors such as `no instance of ...` mean the rules never asked for that task; report it.
- Simulation skips Temporal and connectors; it does not test them.

## Anti-Patterns

- **Mistake:** Predicting the outcome from the rules.
  **Why it happens:** The rules seem easy to follow.
  **Instead:** Run `simulate` and report its output.
- **Mistake:** Expecting cancel to finish a case.
  **Why it happens:** A cancel is only a request.
  **Instead:** Add the cancel or compensate outcome event and check `lifecycle` is empty.
- **Mistake:** Using `not_found` right after an invocation.
  **Why it happens:** It looks like the request was lost.
  **Instead:** Answers inside the visibility delay are ignored; set `at` later.
