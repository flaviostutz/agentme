---
name: check-rules-graph
description: >
  Lints a stateful rules engine ruleset for cycles, dead ends, unreachable goals and unsafe task rules, and exports the facts and rules graph. Use after writing or changing rules.
metadata:
  author: agentme
  version: "3.3.0"
  updated: 2027-01-02
---

## Overview

Run the library's static checks and explain each problem. Follows
[agentme-ref-rulesaga-edr-policy-101](../../101-rego-rules.md) and
[agentme-ref-rulesaga-adr-policy-203](../../../../adrs/data/203-aggregates.md).

### Inputs

#### Required
- Rules folder and catalog.

#### Optional
- Fact or rule the user asks about.

### Outputs

#### Contents
- Lint result, explanations and, when asked, the graph.

#### Changes
- Temporary graph files in `.tmp/rules-graph/<app>/`, written by `temposaga graph`, never committed.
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
as soon as a rule asks for a task, and `--data <module:attribute>`
when the application fetches data that has no file in `<app>/<aggregate>/data/`.

1. Run `temposaga lint <catalog>`. Never judge the rules by reading them only.
2. Each message starts with `<file>:<line>: <rule id>`; open that place. For each problem, name the rule id, what would go wrong at run time and the smallest fix.

| Message | Cause | Fix |
|---|---|---|
| depends on its own reply, status or firing | the rule would remove the task it is waiting for | state the need only |
| negation must also read | a missing answer would read as "no" | read the reply positively too |
| dependency cycle | outputs never settle | break the loop with an input |
| dead end, unreachable goal | a fact nothing can produce | add the producer or remove the rule |
| without a gate | an LLM result would act alone | require the declared gate fact |
| manifest.json is out of date | rules or catalog changed since the last build | run `temposaga build` |
| no title, description, `relevance`, `risk`, `policies`, or unknown field | rule not documented, or old fields left | ask for the business facts; never invent them |
| no attribute, is never, compared with a | rule and fact model disagree | fix the rule, or the model if the business changed |
| writes ... of aggregate ... | a folder writes another aggregate's fact | move the rule to the owner, or to `shared` if it spans several |
| output key, needs an "item" | the engine would ignore or misread the output | use `name`, `rule`, `item`, `value` or `params` |
| params, value, is ... and gets | the output does not fit its pydantic model | fix the rule, or the model if the business changed |
| no connector, orphan adapter, no async | rules and adapters disagree | add, register or remove the connector |
| orphan fact, orphan task, published but | declared and unused | remove it, or add the rule that was meant to use it |
| inputs and data are read only | a rule writes `input` or `data` | write a `derived` fact instead |
| `input.facts` is gone, there is no clock in rules | old path, or a rule reads the time | read `input.<aggregate>.<name>`; take the date as a business input |
| data of ..., schema mismatch | data is missing or does not match its model | fix the data file or `--data`, or the model if the business changed |
| produces nothing | a misspelled `emit` or `task`, or a dead helper | rename or delete it |
| is not published | a rule reads another aggregate's private fact | read its published conclusion, or ask the owner to publish one |
| no description, description has ... words | a fact, task, goal or attribute is unexplained | ask the business what it means |
| rule id must be | the id does not say the intent | rename to `<aggregate>.<verb>_<object>` |
| different values at once | two rules may both fire and disagree | ask which wins, then write that as a condition in the rule bodies |
| forbidden builtin every | `regopy`, which can be configured, answers it wrongly in functions | negate a helper that finds one item breaking the condition |
| system functions, which only the regorus engine runs | `opa` or `regopy` is configured | use `regorus`, or remove the call |
| regorus does not have the built-in | the default engine is built without it, such as `time.*` | compare numbers or text given as inputs or data |
| needs a priority, has the priority of | a tie between goals cannot be settled | ask the business which wins; number them distinctly |
| declare a model for the attributes of | a rule gives a goal aspects nobody described | add a `model` to the goal |
| regorus (or regopy) cannot run | the configured engine rejects what `opa` accepts | rewrite the construct named in the message |

3. Change rule files only when the user asked for fixes. Fix a self-dependency before the messages it causes.
4. When lint reports problems only about the manifest, and after changing rules, run
   `temposaga build <catalog>`, then lint again. Build regenerates it; tell the user to commit it.
5. After a clean lint, run `temposaga scenarios --catalog <app>.models:MODELS --rules <app>`, which lint does not do.

   | Message | Cause | Fix |
   |---|---|---|
   | no scenario test | an aggregate has no business scenario | add one in `tests/<app>/<aggregate>/` |
   | fires in no scenario | the rule is dead or untested | add a scenario with its expected result, or remove the rule |
   | expected ..., got | the rules and the scenario disagree | ask which is right; fix that one |
   | only regorus produces, only opa produces | the two engines read a construct differently | rewrite the construct; report the case |
   | rules failed | the rules cannot evaluate the facts of the scenario | rewrite the construct named in the message |

6. Check that each changed rule still has a true description, and report any that is not. No
   check does this.
7. To answer "what depends on X", run `temposaga graph <catalog>` and read `rules-all-graph.json` in the folder it
   prints: `facts.<type.aggregate.name>.read_by`, `written_by` and the edges. An `unwinds` edge means that reaching the goal cancels or compensates the task.

## Examples

- "Check my rules" runs lint and the scenarios and reports each problem with its fix.
- "What can change the payment task?" reads the graph and lists the rules with an edge into `task.payment.charge`.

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
- **Mistake:** Running `build` to get past rule errors.
  **Why it happens:** The stale manifest is the first message seen.
  **Instead:** Fix the rules first; `build` writes nothing for a broken ruleset.
