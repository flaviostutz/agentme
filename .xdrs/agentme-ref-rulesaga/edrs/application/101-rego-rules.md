---
name: agentme-ref-rulesaga-edr-policy-101-rego-rules
description: How to write OPA Rego rules for a stateful rules engine - emit and task contract, mandatory rule descriptions, supported subset for regopy, negation guards and lint. Use when writing or reviewing rules.
apply-to: Rego rules of stateful rules engines
valid-from: 2026-12-29
---

# agentme-ref-rulesaga-edr-policy-101: Rego rule authoring

## Context and Problem Statement

Hundreds of rules written by different people share facts. A rule can silently create loops, dead ends or decisions on missing data.

How are rules written so they can be checked before running?

## Decision Outcome

**Every rule package produces two literal-named sets, `emit` and `task`, over `input` and `data`, inside a verified Rego subset.**

### Details

```rego
# METADATA
# description: >-
#   Collects the money of a cleared order. It depends on approval only through the
#   published clearance, and the order aggregate reads its published result.
package rules.payment.collection

import rego.v1

# METADATA
# title: payment.charge_cleared_order
# description: >-
#   A cleared open order is charged once through the payment provider, and nothing uncleared
#   is ever charged.
# custom:
#   relevance: The shop must collect payment before an order can be completed.
#   risk: Double charging is prevented by the idempotency key.
#   points_of_attention: Changing who grants clearance changes what gets charged; open cases may be refunded.
#   policies: /.xdrs/_local/bdrs/operations/001-payments.md
task contains {
	"name": "task.payment.charge",
	"item": id,
	"params": {"amount_minor": clearance.amount_minor},
	"rule": "payment.charge_cleared_order",
} if {
	clearance := input.derived.approval.payment_clearance[id]
}
```

#### 01-rules-must-be-organised-by-aggregate

Rule files MUST live at `<app>/<aggregate>/rules/<topic>.rego` with package `rules.<aggregate>.<topic>`, following
[agentme-ref-rulesaga-adr-policy-203](../../adrs/data/203-aggregates.md). A package MUST NOT have
more than 25 `emit` and `task` rules, because evaluation time grows with the square of the outputs of a package.

#### 02-names-must-be-literal

Every output MUST state a literal `name` and a unique literal `rule` id, and facts MUST be read with literal paths: `input.<aggregate>.<name>`, `data.<aggregate>.<name>` and
`input.<type>.<aggregate>.<name>` for the other types. Rules MUST NOT import or alias `input` or `data` as a whole. The functions of rule `15` are no facts:
`import data.system` is the one import of `data` allowed.
Item ids MAY be dynamic. Item outputs add `"item"`. Helpers MAY be used; the whole fact is passed to them (`answered(input.reply.payment.charge, id)`) so the read stays visible.

#### 03-task-rules-must-state-need-only

A task rule MUST NOT depend, directly or through other facts, on its own `reply`, `task`, `lifecycle` or `issue`. A timer rule MUST NOT depend on its own firing. A deadline rule MUST test that the task is still `pending`.

A rule MAY tag its session or count a business event by wanting a system task, which runs nothing, per
[agentme-ref-rulesaga-edr-policy-103](103-system-tasks.md).

#### 04-negation-must-be-guarded

A rule negating a fact that depends on a `reply` MUST also positively read that reply, so a missing answer is not read as "no". Negating optional data that is absent is allowed, because the data of a
ruleset does not arrive later in a session.

#### 05-rules-must-be-deterministic

Rules MUST NOT use `time.now_ns`, `http.send`, `rand.intn`, `uuid.rfc4122` or `opa.runtime`. There is no clock:
[agentme-ref-rulesaga-adr-policy-102](../../adrs/application/102-evaluation.md) rule `09`.

#### 06-rules-must-stay-in-the-verified-subset

Rules MUST NOT call a built-in that the configured engine lacks. The `acceldata-regorus` wheel has none of `time.*`,
`semver.*`, `net.*`, `crypto.*`, `io.jwt.*`, `uuid.*`, `urlquery.*`, `uri.*`, `yaml.*`, `graph.*` and `walk`, among
others, and lint refuses them: a date MUST come in as a number or as text that rules compare as it is.
Only `regorus` has the functions of rule `15`.

Rules MUST NOT use `every`: `regopy` answers it wrongly inside functions, without an error. Rules MUST NOT use
`some k, v in` inside comprehensions, which `regopy` cannot load. The adapter MUST enable strict built-in errors and treat any non-ok result as a failed evaluation. It MUST evaluate outside the worker process: `regopy` never frees memory when loaded after the Temporal SDK. One evaluation MUST have a time limit. Which engine runs
is set by [agentme-ref-rulesaga-adr-policy-102](../../adrs/application/102-evaluation.md) rule `11`.

#### 07-llm-results-must-be-gated

A mutating task whose need depends on an LLM reply MUST also depend on a declared gate: a confidence threshold or a human approval reply.

#### 08-every-rule-must-be-described

Every `emit` and `task` rule MUST have a `# METADATA` block with exactly these fields:

| Field | Required | Content | Words |
|---|---|---|---|
| `title` | yes | the value of the rule's `"rule"` output, on the line before `description` | - |
| `description` | yes | prose connecting facts, objective, trigger and result | 6 to 49 |
| `custom.relevance` | yes | why the rule exists for the business: mitigation, customer requirement, experience, operations, support, legal limit | under 30 |
| `custom.risk` | yes | what can go wrong and what protects against it; `none` if there is nothing | under 20 |
| `custom.policies` | yes | paths of XDRS policies or names of regulations requiring or favouring the rule; `none` if none | under 20 |
| `custom.points_of_attention` | no | what to watch when changing or operating the rule | under 30 |

Lint MUST refuse any other `custom` field. It names a rule as `<file>:<line>: <rule id>`, where the rule id is the
`title`, such as `payment/rules/collection.rego:23: payment.charge_cleared_order: no relevance`; the line is where the
rule starts.

A policy path MUST exist. Relevance, risks, points of attention and policies MUST come from the business or a written policy; they
MUST NOT be invented to satisfy lint.

#### 09-descriptions-must-match-the-rule

When what a rule does changes, including a constant or helper it uses, its description MUST be updated in the same
change. Reviewers MUST compare the description with the code; no check does it.

#### 10-every-file-must-be-described

Every rule file MUST have a package `# METADATA` description of 6 to 150 words saying what its rules are about, how
they connect to each other and how they connect to other groups.

#### 11-lint-must-pass

Lint checks the rules, the catalog and the connectors, and MUST NOT read or run scenarios. It MUST fail on any of these:

| Area | Problem |
|---|---|
| Graph | undeclared facts, duplicate rule ids, breaches of rules 02 to 05 and 07, dependency cycles, facts nothing can produce, unreachable goals |
| Write isolation by type | a task rule writing anything but `task.*`; an `emit` rule writing anything but `derived`, `goal`, `alarm` or `timer`; any rule writing `input`, `data`, `reply`, `task`, `lifecycle` or `issue` from `emit` |
| Write isolation by aggregate | a fact written from outside its owner, except from `shared` |
| Read isolation | an unpublished fact of another aggregate read by a rule or a task key fact |
| Data | required data missing, data not matching its model or with unknown attributes, data no rule reads, an old `input.facts` path or `input.system` |
| Output shape | a key other than `name`, `rule`, `item`, `value`, `params`; a missing `item` on a task or keyed fact; an `item` on a fact without items |
| Schemas | unknown attributes, wrong types and values not allowed, also inside functions; `params` or `value` not matching their pydantic model, including the type and allowed values of what they copy; a key fact path that does not exist |
| Adapters | a task without a connector, a connector without a task, a connector missing an operation its contract promises, a connector outside its aggregate, an adapter module no task uses |
| Orphans | a fact no rule produces or reads, a task no rule asks for, a published fact no other aggregate reads, a helper rule nothing uses |
| Modelling | breaches of rules 08 to 10 and of [agentme-ref-rulesaga-adr-policy-203](../../adrs/data/203-aggregates.md): descriptions, attribute meanings, rule ids, folders, file size, missing sample replies |
| Conflicts | two rules that may give one fact, goal, timer or task different values at once (rule 12) |
| Engine | `every`, a file the configured engine cannot load, a built-in it lacks, a function of rule `15` on another engine than `regorus` |
| Goals | a goal without a `priority`, two goals with the same one, or goal attributes not matching their model |
| Build | `manifest.json` not matching the rules and catalog (rule 14) |

Lint of a session application is `temposaga lint`, which also runs everything `regosaga lint` checks, and MUST be run
with `--connectors` when any rule asks for a task. Rules used without sessions are checked with `regosaga lint`,
which has no connector checks. Lint and `build` need all required data: the files of the application are read, and
`--data <module>:<attribute>` adds or replaces what the application fetches.

`opa check --schema` alone MUST NOT be relied on: it does not type-check entries of keyed maps.

#### 12-rules-must-not-conflict

Two rules writing the same fact, goal, timer or task MUST either give the same value or `params`, or state conditions in
their own bodies that cannot hold together. Lint recognises these exclusions:

- the same attribute compared with two different literals, or with `==` and `!=` of one literal
- numeric ranges that do not overlap
- an attribute required by one rule and negated with `not` by the other
- a task required to be `pending` by one rule, and its reply read by the other

Conditions hidden in helpers or functions do not count. Lint assumes both rules speak of the same item, so a clash
between two different items found through one rule is still only caught at run time, as an issue.

#### 13-every-rule-must-fire-in-a-scenario

Every `emit` and `task` rule MUST produce an output in at least one scenario of the application. A rule no scenario
can make fire MUST be removed. `temposaga scenarios`, or `regosaga scenarios` for fact sets (`evals`) of rules used
without sessions, checks this and MUST pass as well as lint. It MUST fail on an aggregate without a scenario, a rule
that fires in none, a scenario that does not get what it expects or in which the rules fail to evaluate, and any
evaluation where the configured engine and `opa` produce different outputs. Rules that call a function of rule
`15` are not compared with `opa`, which has none, so scenarios run on `regorus` alone for the whole application. `build` and lint do not need scenarios, so a new rule
can be built and tried with `simulate` before its scenario exists.

#### 14-build-must-produce-what-lint-only-checks

`temposaga build`, or `regosaga build` for rules used without sessions, MUST be the only command that writes `manifest.json`. It writes nothing
while the rules or the catalog have errors. `lint` MUST NOT write; it fails on anything out of date.
The manifest MUST be committed. A pipeline that runs `build` before `lint` MUST also fail when the build changes a committed file.

`manifest.json` holds what the engine needs: a `build` fingerprint of the rules and data files and catalog declarations, the
`inputs` that rules read and the task `depends_on`. At startup the engine MUST refuse to run when `manifest.json` is
missing or incomplete, or when its `build` differs from what is loaded. A changed body of a `step` function, and the
rules shipped inside the library, are not part of `build`.

#### 15-functions-come-only-from-the-library

Rules MAY call the functions that rulesaga provides, after `import data.system`. Applications MUST NOT add their
own. A function of the library MUST be pure: no side effects, no external calls, standard library only. One call
SHOULD take less than 2 ms, and its documentation MUST state the input size measured to stay within that.

| Function | True when | Within 2 ms |
|---|---|---|
| `system.name_similarity(a, b)` | the names are similar, at 0.95 or more | names of up to 350 characters |
| `system.name_similarity_at(a, b, min)` | the similarity reaches `min`, from 0 to 1 | names of up to 350 characters |

Similarity is Jaro-Winkler, ignoring case, surrounding spaces and the accents of Latin, Greek and Cyrillic
letters. Two blank names are similar. A name that is not text, or a `min` outside 0 to 1, gives false. Similar does
not mean the same person. A call on a missing fact is undefined, so `not` of it is true: rule `04` applies.

## References

- [OPA policy language](https://www.openpolicyagent.org/docs/policy-language)
- [agentme-ref-rulesaga-adr-policy-201](../../adrs/data/201-facts.md) - Fact types
