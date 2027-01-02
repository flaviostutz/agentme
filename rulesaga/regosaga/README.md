# regosaga

Forward rules over typed facts with OPA/Rego. You give it facts, it runs the rules until no fact changes and
returns what follows. It keeps no state and causes no side effects. **Version 0.x: not proven in production.**

Stateful execution on Temporal is [temposaga](../temposaga/), which uses this package.

## Evaluate

```python
from regosaga import Aggregate, Catalog, FactType, Ruleset, TaskContract, load_data

catalog = Catalog.from_aggregates(Aggregate("payment", facts=(...), tasks=(...)))
ruleset = Ruleset("rules", catalog, data=load_data("rules"))  # rules and data are loaded once
result = ruleset.eval({"order": {"details": order}}, now=1000)  # an input, as {aggregate: {name: value}}
result.facts, result.sources, result.added, result.updated, result.removed, result.rounds
```

A full catalog: [the test fixture](tests/fixtures/shop/catalog.py).

For a new order of 10000 minor units the [order payment example](../examples/order-payment/) returns a clearance, a
timer and one wanted task:

```python
result.added == [
    "derived.approval.payment_clearance[o1]",
    "task.payment.charge[o1]",
    "timer.order.payment_deadline[o1]",
]
result.facts["task"]["payment"]["charge"]["o1"]
# {"params": {"amount_minor": 10000}, "rule": "payment.charge_cleared_order"}
result.sources["derived.approval.payment_clearance"]
# {"rules": ["approval.clear_small_order"]}
```

With `load_data("order_payment", {"approval": {"limits": {"limit_minor": 5000}}})` the same order asks for
`task.approval.review[o1]` instead.

```mermaid
flowchart LR
  F[app files and fetched values] --> L[Ruleset: check data, load rules and data once]
  L --> V[eval: check inputs and replies] --> C[drop earlier conclusions]
  C --> R[run all rules]
  R -->|outputs changed| R
  R -->|settled| G[pick goal, check outputs] --> O[facts, sources and changes]
```

| In a rule | In Python (`facts` and `result.facts`) |
|---|---|
| `input.<aggregate>.<name>` | `facts[aggregate][name]` |
| `input.<type>.<aggregate>.<name>`, with type `reply`, `task`, `derived`, `goal`, `alarm`, `timer`, `lifecycle` or `issue` | `facts[type][aggregate][name]` |
| `data.<aggregate>.<name>` | given to `Ruleset`; not in `facts` or in the result |
| a fact with items, followed by `[id]` | `{id: value}` |

| Rule | Detail |
|---|---|
| Conclusions are rebuilt every time | Earlier `derived`, `goal`, `alarm` facts only tell what changed |
| Which rules gave a conclusion | `result.sources[name]["rules"]` |
| Timers need their earlier `timer` facts | Without them a timer starts again at `now` |
| There is no clock in rules | A date to compare with is an input or data; `now` serves timers only |
| `task.*` in the result are wishes, `{params, rule}` | Task facts you pass in are your records, each with a `status`. Passing `result.facts` back unchanged is not supported |
| Goals that hold at once | The lowest `priority` wins |
| Errors raise `EvaluationError` | Bad facts, conflicting values, or no result after `max_rounds` (20). Fact values are never quoted |

No `manifest.json` is needed to evaluate. `eval` never lints.

## Data

Data configures the rules: price tables, limits, roles. It is the same for every case, and rules only read it.

```text
before an evaluation:  load_data(app) + overrides -> Ruleset checks it and loads it with the rules
in every evaluation:   input facts + data -> conclusions, tasks, timers, goal
```

Each aggregate has one root model. Every attribute is one fact, with a model of its own:

```python
class OrderData(BaseModel):
    approval_limits: ApprovalLimits = attribute("...")  # required: data.order.approval_limits
    prices: PriceTable = attribute("...", published=True)  # read by other aggregates too
    promotions: Promotions | None = attribute("...", default=None)  # optional


AGGREGATE = Aggregate("order", data=OrderData, facts=(...), goals=(...))
```

Values that ship with the rules are files, `<app>/<aggregate>/data/<fact>.json`, one fact each:

```text
app/order/data/approval_limits.json    {"limit_minor": 50000}
app/order/data/prices.json             {"by_sku": {"lamp": 30000}}
```

```python
Ruleset("app", catalog, data=load_data("app"))  # the files
Ruleset("app", catalog, data=load_data("app", {"order": {"prices": fetched_prices}}))  # one fact replaced, whole
Ruleset("app", catalog, data={"order": {...}})  # no files at all
```

```rego
task contains {"name": "task.approval.review", "item": order.order_id, "params": {"amount_minor": order.amount_minor}, "rule": "order.ask_large"} if {
	order := input.order.details
	order.amount_minor > data.order.approval_limits.limit_minor
}
```

| Rule | Detail |
|---|---|
| Nothing is loaded by itself | Only what is given to `Ruleset`; `load_data` reads the files |
| Checked when the ruleset is created | Required facts present, no unknown attribute, no conversion of types; else `InvalidFactError` |
| Read only | Lint refuses a rule that writes `data` or `input` |
| An optional fact that is absent | `not data.order.promotions` is true |
| Private to its aggregate | Unless its attribute is `published=True` |
| No secrets or personal data | `temposaga` records data in plain text in session histories |

Policies: [facts](../../.xdrs/agentme-ref-rulesaga/adrs/data/201-facts.md),
[catalog](../../.xdrs/agentme-ref-rulesaga/adrs/data/202-catalog.md),
[aggregates](../../.xdrs/agentme-ref-rulesaga/adrs/data/203-aggregates.md),
[evaluation](../../.xdrs/agentme-ref-rulesaga/adrs/application/102-evaluation.md).

## Functions

rulesaga provides a few functions to rules; applications cannot add their own. They run on `regorus` only.

```rego
package rules.payment.matching

import data.system
import rego.v1

emit contains {"name": "derived.payment.payer_matches", "rule": "payment.match_payer"} if {
	system.name_similarity(input.order.buyer.name, input.payment.payer.name)
}
```

| Function | True when |
|---|---|
| `system.name_similarity(a, b)` | the similarity of the names is 0.95 or more |
| `system.name_similarity_at(a, b, min)` | it reaches `min`, from 0 to 1 |

```text
evaluation -> regorus child process -> system.* (functions.py, Python)
lint       -> opa check with a stand-in (names, argument counts) -> load in regorus
scenarios  -> rules call a function? regorus only : regorus compared with opa
```

### Name similarity

Jaro-Winkler, after dropping case, surrounding spaces and the accents of Latin, Greek and Cyrillic letters. Words
are compared in the order given.

| Names | At 0.95 |
|---|---|
| `José Pereira` / `jose pereira` | true |
| `Jonathan Smith` / `Jonathon Smith` | true |
| `Daniel` / `Daniela` (different people) | true |
| `John Smith Jr` / `John Smith Sr` (different people) | true |
| `John Smith` / `Jon Smyth` (0.92) | false |
| `Søren Berg` / `Soren Berg` (`ø` is a letter, not an accent) | false |
| `John Smith` / `Jane Smith` (0.88) | false |
| `Smith John` / `John Smith` | false |

- **True means similar, not the same person.** No threshold finds every match and refuses every other name.
- Two blank names are similar. A name that is not text, or a `min` outside 0 to 1, gives false.
- A call on a missing fact is undefined, so `not system.name_similarity(...)` is then true.
- No length limit. Measured on one Linux machine: 0.1 ms for 50 characters, 1.5 ms for 300; the 2 ms benchmark is
  passed between 350 and 400. The evaluation limits of the engine stop a far too long name.
- Lint checks the function name and argument count, not the argument types.
- One function in the rules of an application turns off the `opa` comparison of all its scenarios.

Policy: [rule 15 of the Rego rules](../../.xdrs/agentme-ref-rulesaga/edrs/application/101-rego-rules.md).

## Engines

One engine runs the rules, set by configuration. Nothing switches engines while running: what the chosen engine
cannot do is a failed evaluation.

| `engine=` | Runs as | Use it for |
|---|---|---|
| `"regorus"` (default), [acceldata-regorus](https://pypi.org/project/acceldata-regorus/) | a child process kept warm | running |
| `"opa"` | one `opa eval` for every evaluation | comparing; `opa` must be on the `PATH` |
| `"regopy"` | a child process kept warm | comparing |

```python
Ruleset("app", catalog, engine="opa")  # rules alone
Activities(Processor(catalog, RegoEngine("app", engine="opa")), connectors, secret=secret)  # temposaga worker
```

The commands take `--engine`. The engine is part of the build: `build --engine opa` writes a manifest that only a
worker with `engine="opa"` accepts.

### Why regorus

We use regorus because it evaluates rules much faster than regopy and gets through cases that regopy does not.
Seconds per evaluation, each case cut off after 60 s:

| Case | regopy | regorus |
|---|---|---|
| 1,000 / 10,000 / 30,000 items | 0.51 / 6.7 / 27.9 | 0.041 / 0.40 / 1.23 |
| 200 / 800 / 3,200 rules | 0.31 / 3.1 / 41.3 | 0.012 / 0.050 / 0.25 |
| Join of 100 / 500 / 1,000 items | 0.28 / 6.3 / failed | 0.022 / 0.42 / 1.73 |
| Group of 300 / 1,000 items | 1.26 / 15.2 | 0.12 / 1.30 |
| 100,000 / 2,000,000 data keys | not done / not done | 0.004 / 0.005 |
| 1 MB / 16 MB of facts | 0.14 / 1.26 | 0.019 / 0.24 |
| Generated system of 19 / 143 rules | 0.09 / 0.65 | 0.03 / 0.05 |
| Generated system of 1,043 / 5,123 rules | 1.96 / not done | 0.11 / 0.60 |

How to read the figures:

- Measured on 2027-01-01 on one 8-CPU Linux machine, one run per case, with `acceldata-regorus` 0.13.0. Compare
  the engines with each other; do not expect the same seconds elsewhere.
- They time rule evaluation only, without Temporal, where the time of a session is mostly not spent in the engine.
- They do not include loading: `regorus` takes 0.2 s to load 100,000 data keys and 4.8 s to load 2,000,000.
- The cause of the failed join on `regopy` is not known: the error does not say.
- Speed has a price: see the limits below.

To measure again, run the [huge stress tests](tests_stress_huge/README.md) from the [rulesaga folder](..), once
per engine: `make -C regosaga/tests_stress_huge test-stress-huge ENGINE=regopy`, then `ENGINE=regorus`.

### Limits of regorus

`regorus` limits to know before writing rules:

- It lacks about 100 OPA built-ins, including `time.*`, `semver.*`, `net.*`, `crypto.*`, `uuid.*` and `walk`. `lint`
  refuses rules that call one.
- It computes decimals in floating point and counts an emoji as 2 characters. Keep money in minor units.
- The wheels cover Linux (glibc 2.34 or newer, x86_64 and arm64) and macOS on arm64.

## Lint, scenarios, build and graph

```bash
regosaga lint  --catalog shop.catalog:MODELS --rules shop     # checks the rules and facts only; writes nothing
regosaga scenarios --catalog shop.catalog:MODELS --rules shop # runs the fact-set scenarios
regosaga build --catalog shop.catalog:MODELS --rules shop     # writes manifest.json
regosaga graph --catalog shop.catalog:MODELS --rules shop     # diagrams in .tmp/rules-graph/shop/
regosaga eval  --catalog shop.catalog:MODELS --rules shop --facts facts.json --now 1000
```

`lint`, `build`, `eval` and `scenarios` read the data files of the application; `--data module:attribute` adds or
replaces values it fetches (a function is called). All required data must be there.

`lint` finds dependency cycles through negation, unknown or wrongly typed facts, rules that can give one fact two
values, orphan and unreachable facts and goals, missing business descriptions, and rules that fail to load in
the engine. It reads no scenario. It needs the `opa` binary, as `scenarios` does. The same is available as
`regosaga.lint(rules_dir, catalog)` and `regosaga.scenarios(rules_dir, catalog)`.

A scenario is a JSON file in `tests/<rules folder>/<aggregate>/`, beside the rules folder. `scenarios` needs one
for every aggregate, every rule to fire in one, and the engine and `opa` to agree (not compared when rules call a
[function](#functions)):

```json
{"evals": [{"now": 0,
            "facts": {"order": {"details": {"order_id": "o1", "amount_minor": 100, "status": "open"}}},
            "expect": {"goal": null, "tasks": ["payment.charge:o1"]}}]}
```

## Develop

```bash
make test                                  # unit tests, with coverage of at least 80%
make test-stress test-stress-engines test-stress-huge    # hours; see tests_stress_engines/ and tests_stress_huge/
```

Policies: [agentme-ref-rulesaga](../../.xdrs/agentme-ref-rulesaga/index.md).
