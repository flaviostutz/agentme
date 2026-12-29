---
name: check-rules-graph
description: >
  Lints a stateful rules engine ruleset for cycles, dead ends, unreachable goals and unsafe task rules, and exports the facts and rules graph. Use after writing or changing rules.
metadata:
  author: agentme
  version: "2.1.0"
  updated: 2026-12-29
---

## Overview

Run the library's static checks and explain each problem. Follows
[agentme-ref-stateful-rules-engine-edr-policy-101](../../101-rego-rules.md) and
[agentme-ref-stateful-rules-engine-adr-policy-203](../../../../adrs/data/203-aggregates.md).

### Inputs

#### Required
- Rules folder and catalog.

#### Optional
- Fact or rule the user asks about.

### Outputs

#### Contents
- Lint result, explanations and, when asked, the graph.

#### Changes
- The files in `<app>/_generated/`.
- Rule fixes and `manifest.json`, when asked.

### Halt Conditions
- No rules folder or catalog.
- `opa` binary unavailable.

### Runtime Requirements
- Library installed.
- `opa` on the path.

## Instructions

Check first that `opa version` works; halt when it does not. `<catalog>` below is
`--catalog <app>.models:MODELS --rules <app>`, plus `--connectors <module:attribute>`, which lint requires
as soon as a rule asks for a task.

1. Run `stateful-rules lint <catalog>`. Never judge the rules by reading them only.
2. For each problem, name the rule id, what would go wrong at run time and the smallest fix.

| Message | Cause | Fix |
|---|---|---|
| depends on its own reply, status or firing | the rule would remove the task it is waiting for | state the need only |
| negation must also read | a missing answer would read as "no" | read the reply positively too |
| dependency cycle | outputs never settle | break the loop with an input |
| dead end, unreachable goal | a fact nothing can produce | add the producer or remove the rule |
| without a gate | an LLM result would act alone | require the declared gate fact |
| without a version bump | rules changed, manifest did not | run lint with `--write` |
| no description, or `when`, `why`, `what`, `risk`, `policies` | rule not documented | ask for the business facts; never invent them |
| description not reviewed | the logic changed and the text did not | compare both, update the text, or `--confirm <rule>` if it still holds |
| no attribute, is never, compared with a | rule and fact model disagree | fix the rule, or the model if the business changed |
| writes ... of aggregate ... | a folder writes another aggregate's fact | move the rule to the owner, or to `shared` if it spans several |
| output key, needs an "item" | the engine would ignore or misread the output | use `name`, `rule`, `item`, `value` or `params` |
| params, value, is ... and gets | the output does not fit its pydantic model | fix the rule, or the model if the business changed |
| no connector, orphan adapter, no async | rules and adapters disagree | add, register or remove the connector |
| orphan fact, orphan task, published but | declared and unused | remove it, or add the rule that was meant to use it |
| produces nothing | a misspelled `emit` or `task`, or a dead helper | rename or delete it |
| missing or out of date | `_generated/` does not match the rules and models | run lint with `--write`; never edit those files |
| is not published | a rule reads another aggregate's private fact | read its published conclusion, or ask the owner to publish one |
| not defined in its glossary, meaning | a term or attribute is unexplained | ask the business what it means |
| rule id must be | the id does not say the intent | rename to `<aggregate>.<verb>_<object>` |
| no scenario test | an aggregate has no business scenario | add one in `tests/<app>/<aggregate>/` |
| different values at once | two rules may both fire and disagree | ask which wins, then write that as a condition in the rule bodies |
| fires in no scenario | the rule is dead or untested | add a scenario with its expected result, or remove the rule |
| forbidden builtin every | `regopy` answers it wrongly in functions | negate a helper that finds one item breaking the condition |
| needs a priority, has the priority of | a tie between goals cannot be settled | ask the business which wins; number them distinctly |
| declare a model for the attributes of | a rule gives a goal aspects nobody described | add a `model` to the goal |
| removed or renamed | open sessions may depend on it | check open sessions, then `--confirm <name>` |
| stored shape ... changed, no migration | sessions hold data in the old shape | raise `schema_version` and write the migration |
| only regopy produces, only opa produces | the two engines read a construct differently | rewrite the construct; report the case |
| regopy cannot run, rules failed | the run-time engine rejects what `opa` accepts | rewrite the construct named in the message |

3. Change rule files only when the user asked for fixes. Fix a self-dependency before the messages it causes.
4. When lint reports problems only about the version, stale files or the manifest, and after changing rules, run
   `stateful-rules lint <catalog> --write`. It regenerates them; tell the user to commit it. Pass
   `--confirm <rule>` only after reading that rule and its description and finding them consistent.
5. After a clean lint, check that each changed description is true to its rule, and report any that is not.
6. To answer "what depends on X", read `<app>/_generated/rules-all-graph.json`: `facts.<name>.read_by`, `written_by` and the
   edges. An `unwinds` edge means that reaching the goal cancels or compensates the task.

## Examples

- "Check my rules" runs lint and reports each problem with its fix.
- "What can change the payment task?" reads the graph and lists the rules with an edge into `task.payment`.

## Edge Cases

- A clean lint does not prove the rules are right; suggest simulating scenarios.
- Helpers that read facts need the whole fact passed to them, or the read is invisible.

## Anti-Patterns

- **Mistake:** Reporting rules as correct from reading them.
  **Why it happens:** Small rulesets look obviously right.
  **Instead:** Run lint and quote its result.
- **Mistake:** Silencing a self-dependency by routing it through a derived fact.
  **Why it happens:** The direct error disappears.
  **Instead:** The check is transitive; restate the need without the task's own result.
- **Mistake:** Writing a plausible business reason to make lint pass.
  **Why it happens:** The field is required and the reason looks obvious.
  **Instead:** Ask; an invented reason misleads every later reader.
- **Mistake:** Running `--write` while lint still fails.
  **Why it happens:** The stale manifest is the first message seen.
  **Instead:** Fix the rules first; `--write` only bumps a clean ruleset.
