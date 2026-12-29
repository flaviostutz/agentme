# stateful-rules-engine

Reference implementation of a stateful business rules engine for cases that take days or weeks: orders,
applications, claims, payments. **Version 0.x: not proven in production.**

## What it does

Each business case is a *session*. Facts arrive over time. Rules look at all current facts and say which external
work is needed now (a payment, an approval, a model call) and how the case ends. The engine makes the outside
world match: it sends requests, follows them up, and cancels or undoes work that stopped being valid.

```mermaid
flowchart LR
  API[HTTP API and webhooks] -->|signal| WF[Session workflow<br/>owns state]
  WF -->|state + events| PROC[process activity<br/>rules, reconcile, saga]
  PROC -->|new state + commands| WF
  PROC --- REGO[rules port / regopy]
  WF -->|command| EXEC[execute activity]
  EXEC --> CONN[connector per task type] <--> PROV[external party]
  EXEC -->|outcome| WF
```

Life of one external task:

```mermaid
stateDiagram-v2
  [*] --> Wanted
  Wanted --> Requested: send (after approval if declared)
  Requested --> Done: applied
  Wanted --> Settled: retired, never sent
  Requested --> Unwinding: retired
  Done --> Unwinding: retired
  Unwinding --> Settled: cancelled or compensated
  Unwinding --> Stuck: refused
  Stuck --> Settled: operator settles with evidence
  Settled --> Unwinding: late success
```

## Key decisions

| Decision | Consequence |
|---|---|
| Rules state only what is needed now | Cancel and refund logic is written once, in the engine |
| Facts are typed `type.domain_name` | Outside facts are kept; rule conclusions are rebuilt on every change |
| Temporal holds the session state | No search across sessions beyond Temporal; add a projection if you need it |
| Sessions move to new rules on their next event | `preview` shows the effect on open sessions first; there is no automatic rollout or brake |
| The fact model imports no engine, workflow or web library | OPA/Rego and Temporal can be replaced |

Policies behind these: [agentme-ref-stateful-rules-engine](../.xdrs/agentme-ref-stateful-rules-engine/index.md).

## Run the example

```bash
make setup
make test
```

[examples/order-payment](examples/order-payment/) pays and delivers one order, then approves, pays, cancels and
refunds another, on a Temporal test server that skips waiting time.

To start your own project, use the skill
[create-stateful-rules-engine](../.xdrs/agentme-ref-stateful-rules-engine/edrs/application/skills/create-stateful-rules-engine/SKILL.md).

## Use the library

A project writes three things:

1. A **catalog** (`Catalog`, `FactType`, `TaskType`, `Goal`): one `Aggregate` per folder, such as
   [payment/facts.py](examples/order-payment/order_payment/payment/facts.py), assembled in
   [models.py](examples/order-payment/order_payment/models.py).
2. **Rules** in Rego plus `manifest.json`: [example](examples/order-payment/order_payment/payment/rules/collection.rego).
3. A **connector** per task type with `request`, `status`, `cancel` and `compensate`:
   [example](examples/order-payment/order_payment/payment/adapters/connectors/stripe.py). `cancel` reports the fate of the request:
   `not_applied` when stopped, `applied` when too late. Put the provider's own code or message in
   `Outcome.detail`: operators see it in the issue.

Then start a worker and send inputs:

```python
activities = Activities(Processor(MODELS, RegoEngine("order_payment")), connectors, secret=reply_secret)
async with worker(client, activities):
    await Sessions(client).send_input("order-1", "input.order", {...})
```

HTTP API: `create_app(Sessions(client), MODELS, Secrets(tokens, webhook_secret, reply_secret))` in
`stateful_rules.adapters.http.api`. It serves inputs, operator actions, signed reply webhooks, session facts,
task explanations, stuck sessions and Prometheus metrics. Terminate TLS in front of it.

### How a project is organised

One folder per aggregate holds its facts, rules, algorithms and connectors, and `tests/` mirrors it. `_generated/`
holds the graph and diagrams; it is never read at run time, and lint fails when it differs from the code.
An aggregate reads another only through published facts. Every rule, fact and attribute carries its business
meaning. See the [aggregates policy](../.xdrs/agentme-ref-stateful-rules-engine/adrs/data/203-aggregates.md), the
[rule authoring policy](../.xdrs/agentme-ref-stateful-rules-engine/edrs/application/101-rego-rules.md) and the
[example](examples/order-payment/order_payment/).

### Command line

Every command takes `--catalog module:attribute`.

| Command | Purpose |
|---|---|
| `stateful-rules lint --rules app [--write] [--confirm rule] [--connectors module:attr]` | Static checks; `--write` regenerates `_generated/` and bumps the ruleset version |
| `stateful-rules graph --rules app [--check]` | Write only `_generated/` |
| `stateful-rules scenarios --rules app [--tests folder]` | Run the business scenarios of every aggregate |
| `stateful-rules simulate --rules app --events events.json` | Try a scenario without external calls |
| `stateful-rules preview --rules new-rules [--details] [--follow]` | What these rules would do to every open session, now and as replies arrive; sends nothing |
| `stateful-rules reconcile [--connectors module:attr]` | Ask providers about every open task and compare their own lists with the sessions |
| `stateful-rules replay --events events.json` | Deliver input events again, one by one per session |
| `stateful-rules sessions`, `show`, `explain`, `stuck` | Inspect sessions |
| `stateful-rules send`, `approve`, `settle`, `resolve`, `reopen` | Act on a session |

`lint` and `graph` need the `opa` binary; evaluation uses `regopy`. `lint` also loads the rules in `regopy`,
rejects rules that may give one fact two values, and runs the scenarios to find rules that never fire and places
where `regopy` and `opa` disagree. It asks for `--confirm` when a rule or task type disappears.

### Goals

A session ends with one goal. Give each a distinct `priority`: if several hold in the same pass, the lowest number
wins. Put variations of an ending in the goal's `model`, which the rule fills through `value`, instead of adding goals.

### Changing stored data

Raise `schema_version` in `Catalog.from_aggregates` and give the owning aggregate the step:
`Aggregate("order", ..., migrations={1: {"input.order": add_currency}})`. Each session is migrated at its next
event. If it cannot be, its events wait, nothing is sent and an issue is raised, until a release fixes it.

### Test what you plug in

`stateful_rules.testing` has `check_step_function(task_type)`, `check_connector(connector, context)` and
`check_undo(connector, context, happen=...)` for cancel, compensation and `list_effects`.

`make test` runs the fast tests. `make test-integration` runs those that need a real Temporal server.
`make test-stress` runs
[the stress tests](lib/tests_stress/README.md), which try to break the engine and check that no effect is repeated or
lost and no session waits unreported. They must pass before a release.

A connector may also implement `list_effects(since)`, as the example's `PaymentProvider` does.

## When a provider misbehaves

The engine never guesses. It stops sending, keeps the session open and shows an `issue.<domain>` item with the
idempotency key, the provider's reference, the last answers with time and message, and the problem:

| The provider | Problem shown | The engine meanwhile |
|---|---|---|
| reports a payment as done and as failed | `contradictory_answers` | keeps it as paid; rules can hold the next step on `issue.<domain>` |
| reports a refund as done and as refused | `compensation_failed` | waits for an operator |
| confirms a request or refund, then does not know it | `forgotten_by_party` | keeps asking, does not send again |
| denies a request or refund `max_sends` times (10) | `never_arrives` | keeps asking, does not send again |
| returns an earlier, replaced effect for a new request | `reference_reused` | keeps it as paid, waits for an operator |
| reports a payment as done and as failed, and the order is then cancelled | `contradictory_answers` | asks the status before any refund |
| reports a second effect, or other content for the same one | `duplicate_reply`, `reply_changed` | uses the first answer |
| sends a reply that is unreadable or above `max_reply_bytes` | `invalid_reply` | counts the effect, does not use the reply |

An answer that is wrong but never contradicted cannot be seen from inside: "refunded" without a refund closes the
session. Only the comparison with the provider's own list finds it: run
`stateful-rules reconcile --connectors <module>:<connectors> --since 48` daily.

## Limits

- Load figures exist for one machine only, see [Load](#load). State travels through each evaluation: above 1 MB no new
  task is requested, above 1.2 MB no new input or reply body is stored, and one event may have 400 KB. Cancels and
  refunds still run.
- Finding stuck sessions reads running sessions one by one.
- After a restore, tasks created after the backup are only found when their connector has `list_effects`.
- `preview --follow` is a forecast: every party answers alike, no new input arrives and replies are each task type's
  `sample_reply`.
- Not tested against a real payment provider or a production Temporal cluster.
- Not provided: batch rollout with a brake, personal data store, read projection. Each has an entry in [TODO.md](TODO.md).
- A state above the cap holds new tasks until the case ends; settled tasks are not pruned.
- Idempotency keys contain the id of the first event. Use a new event id when a business id is used again after
  Temporal's retention expired.
- When inputs can overtake each other, send `sequence`; without it the last arrival wins.
- Irreversible actions cannot be undone; declare them `irreversible`.

## Restore a backup

1. Restore Temporal and start all workers with `Activities(..., frozen=True)`. They send nothing and ask providers
   for the status of every open task.
2. Run `stateful-rules reconcile --connectors <module>:<connectors> --since <hours since the backup, with margin>`.
   What the providers list and the sessions lost is taken up again, to be undone.
3. Deliver the input events since the backup again, with their original ids:
   `stateful-rules replay --events events.json`, a list of `{"session", "name", "value", "event_id"}` in order.
4. Run `reconcile` until `unchecked` is empty, check `types_without_list` by hand, then start workers without
   `frozen`.

## Load

`make -C lib benchmark` takes about a minute. On one laptop with 8 cores, one worker and the Temporal development
server:

| Rules | Per package | Items | First pass ms | Later pass ms | State KB |
|---|---|---|---|---|---|
| 10 | 10 | 10 | 100 | 29 | 5 |
| 100 | 100 | 10 | 1016 | 478 | 10 |
| 100 | 10 | 10 | 440 | 199 | 10 |
| 300 | 10 | 10 | 1732 | 826 | 20 |
| 300 | 25 | 10 | 1923 | 948 | 20 |
| 10 | 10 | 300 | 1204 | 646 | 135 |
| 10 | 10 | 1000 | 11717 | 6368 | 450 |
| 100 | 10 | 300 | 3754 | 1919 | 140 |

- Keep packages at 25 rules or fewer; lint checks it. The second line shows the cost of one large package.
- `regopy` needs time that grows with the square of the items: above about 300 items in one session a pass takes
  more than a second. Split larger cases into several sessions.
- 300 sessions started at once reached 28 to 34 payment requests per second. Reading 1,000 open sessions for `stuck`,
  `preview` or metrics takes 15 to 20 seconds.

## Release

Set the version in `lib/pyproject.toml` and push the tag `stateful-rules-engine/lib/<version>`. The workflow runs
`make test-integration` and `make test-stress` and stops if either fails, then publishes to PyPI with trusted publishing, which must be configured
once on PyPI for this repository, workflow `publish-stateful-rules-engine.yml` and environment `pypi`. A version with
`rc` or `dev`, such as `0.2.0rc1`, goes to TestPyPI instead; that needs the same setup there with environment
`testpypi`.
