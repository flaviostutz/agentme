# rulesaga

Reference implementation of a stateful business rules engine for cases that take days or weeks: orders,
applications, claims, payments. **Version 0.x: not proven in production.**

## What it does

Each business case is a *session*. Facts arrive over time. Rules look at all current facts and say which external
work is needed now (a payment, an approval, a model call) and how the case ends. The engine makes the outside
world match: it sends requests, follows them up, and cancels or undoes work that stopped being valid.

```mermaid
flowchart LR
  API[HTTP API and webhooks] -->|signal| WF[Session workflow<br/>owns state]
  WF -->|state + events| PROC[rules:eval activity<br/>rules, reconcile, saga]
  PROC -->|new state + commands| WF
  PROC --- REGO[rules port / regorus]
  WF -->|command| EXEC[one activity per task operation]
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

## Two packages

| Package | What it is | Depends on |
|---|---|---|
| [regosaga](regosaga/README.md) | Stateless rules: fact catalog, `eval` until no fact changes, lint. No side effects | `acceldata-regorus`, `pydantic` |
| [temposaga](temposaga/) | Stateful sessions on Temporal: external tasks, retries, undo, operations | `regosaga`, `temporalio`, `fastapi` |

`temposaga` depends on `regosaga`, never the reverse, and imports only what `regosaga` publishes. Both carry
one version and are released together. `regosaga` can be used alone.

```mermaid
flowchart LR
  APP[your application] --> T[temposaga] --> R[regosaga] --> E[regorus engine]
  APP -->|standalone| R
  R -.lint.-> OPA[opa]
```

On every change of a session, `temposaga` asks the rules what holds and applies it to its task records:

```mermaid
sequenceDiagram
  participant S as temposaga pass
  participant R as regosaga
  S->>S: record the event
  loop until the tasks stop changing, at most 20 times
    S->>R: eval(facts, now)
    R-->>S: derived, goal, alarm, timer and wanted task.* facts, and their rules
    S->>S: create and retire task records
  end
  S->>S: check the settled result, save, send, cancel or refund
```

Changing the amount of an order, for example: the first evaluation drops the clearance and the payment task and
asks for an approval; the payment result disappears in the next one, after the runtime retired the task record.
While a session is paused, `now` is the time it was paused, so timers stand still.

## Key decisions

| Decision | Consequence |
|---|---|
| Rules state only what is needed now | Cancel and refund logic is written once, in the engine |
| Facts are typed `type.aggregate.name` | Outside facts are kept; rule conclusions are rebuilt on every change |
| `data` facts configure the rules and are read only | Price tables and limits are checked and loaded with the rules, see [Data](#data) |
| Temporal holds the session state | No search across sessions beyond Temporal; add a projection if you need it |
| Sessions are pinned to a Build ID computed from code and rules | Open sessions never meet changed rules; old workers run until they drain, see [Releases](#releases) |
| Rules are a package of their own, without Temporal | The engine can change, and rules can run elsewhere |
| One configured engine runs the rules, `regorus` by default; no fallback | `regorus` is far faster than `regopy` on large rule and fact sets ([measured](regosaga/README.md#why-regorus)); one engine behaves predictably, and the others can be chosen to compare |
| Wanted tasks are output of `eval`, not input of its next round | Task records stay with the runtime, which owns their effects |
| Rules have no clock; dates are business inputs | Results do not depend on when something else happened; only timers act on time |
| Workers lint rules, catalog, data and connectors at startup | A worker with unsafe rules takes no work; its image needs `opa` |

Policies behind these: [agentme-ref-rulesaga](../.xdrs/agentme-ref-rulesaga/index.md).

## Run the example

```bash
make setup
make test
```

[examples/order-payment](examples/order-payment/) pays and delivers one order, then approves, pays, cancels and
refunds another, on a Temporal test server that skips waiting time.

To start your own project, use the skill
[create-rulesaga-engine](../.xdrs/agentme-ref-rulesaga/edrs/application/skills/create-rulesaga-engine/SKILL.md).

## Use the library

A project writes three things:

1. A **catalog** (`Catalog`, `FactType`, `TaskType`, `Goal`): per aggregate folder, facts and goals in
   [payment/facts.py](examples/order-payment/order_payment/payment/facts.py) and tasks in
   [payment/tasks.py](examples/order-payment/order_payment/payment/tasks.py), all assembled in
   [models.py](examples/order-payment/order_payment/models.py).
2. **Rules** in Rego plus `manifest.json`, written by `build`: [example](examples/order-payment/order_payment/payment/rules/collection.rego).
3. A **connector** per task type with `submit` and, as the task type declares, `poll`, `cancel` and `compensate`, the interface of
   [agentme-edr-134](../.xdrs/agentme/edrs/application/134-adapter-lifecycle-contract.md):
   [example](examples/order-payment/order_payment/payment/adapters/connectors/stripe.py). `cancel` reports the fate of the request:
   `no_effect` when stopped, `completed` when too late. Put the provider's own code or message in
   `ExecutionResult.detail`: operators see it in the issue. A `partial` answer on a wanted task raises an
   issue for an operator to accept or undo.

#### Webhooks and other messages of a party

An answer can come from any source: HTTP, a queue, a stream or a function. The examples use webhooks with FastAPI.

One connector serves both directions: it calls the party, and it has the route that takes what the party sends
back. That route does everything for a webhook: it verifies the signature, reads the message, signals the
workflow that asked and answers the party. There is no receiving interface to implement.

```python
class StripeConnector:
    async def submit(self, ctx: Context) -> ExecutionResult:
        intent = await self.api.create_payment_intent(
            amount=ctx.params["amount_minor"],
            idempotency_key=ctx.idempotency_key(255),  # the limit of this provider
            metadata={"temposaga_reference": ctx.reference},  # how the webhook finds the session
        )
        return ExecutionResult(Status.PENDING, external_id=intent.id)

    def router(self, replies: Replies) -> APIRouter:
        router = webhook_router()

        @router.post("/webhooks/stripe")
        async def stripe_webhook(request: Request) -> Response:
            body = await read_body(request)
            if not self.signed(request.headers, body):
                return Response(status_code=401)
            event = json.loads(body)
            ...
            await replies.signal("task.payment.charge", reference, event["id"], result)
            return Response(status_code=200)

        return router


app.include_router(stripe.router(Replies(Sessions(client, TEMPO), reply_secret)))
```

```mermaid
sequenceDiagram
  participant W as Session workflow (id = session id)
  participant C as Connector
  participant P as Provider
  participant H as FastAPI
  W->>C: submit(ctx)
  C->>P: idempotency key, metadata ctx.reference
  P->>H: webhook
  H->>C: POST /webhooks/stripe
  C->>W: replies.signal(): signal the session id of the reference
  C-->>P: 200
```

| Value | What it is | Stored by the library |
|---|---|---|
| `ctx.key` | Identity of one request: the task instance id, `.undo` for its undo. `list_effects` returns it | In the session state |
| `ctx.idempotency_key(limit)` | Hash of `ctx.key`, letters and digits, at most `min(limit, 32)`. The same on every resend | No, computed again |
| `ctx.reference` | `ctx.key` and a signature made with the reply secret: `<session>.<...>~<signature>` | No, checked when it comes back |

- The party stores the reference and sends it back, so there is no lookup table. Where a metadata value is
  too short, use `split_fields` and `join_fields`. Where a message lacks it, the connector reads the request back from the party.
- A refund or dispute the party made on its own is signalled with the request's reference and `undo=True`.
- A genuine message that belongs to no request is signalled with no reference: it is held as an `unknown_instance`
  issue in the session `unmatched-<aggregate>-<task>-<yyyymmdd>` until an operator resolves it.
- Use one `external_id` per request in every message, and report `refused` only when no retry can succeed.
- `webhook_router()` answers 401 for an invalid reference, 409 for a closed session, 429 for a busy one and 503
  for other errors, so that the party sends the message again. `Replies` needs no web framework. A queue consumer
  in the connector does the same, and acknowledges the message only after `signal` returned:

  ```python
  async def on_message(self, replies: Replies, message: Message) -> None:
      sent = json.loads(message.body)  # from a queue only the party can write to
      await replies.signal("task.payment.charge", sent["reference"], message.id, self.translate(sent))
      await message.ack()
  ```

Providers forget idempotency keys (Stripe after at least 24 hours): `poll` must find a request by its reference.
The example's connectors are in-memory stand-ins; no connector here was tried against a live provider.

Every task type declares `mode="sync"` (`submit` answers with the result) or `mode="async"` (the result comes later):

| | `sync` | `async` |
|---|---|---|
| `read_only` | `submit` | `submit`; `poll`, `cancel` optional |
| `mutating` | `submit`, `poll`, `compensate` | `submit`, `poll`, `compensate`; `cancel` optional |
| `irreversible` | `submit`, `poll` | `submit`, `poll`; `cancel` optional |

Each operation runs as the activity `task:<task type>:<operation>`, such as `task:payment.charge:submit`; checking an
undo is `:poll_undo`. `TaskType` also takes, without making a new build:

```python
operations={"submit": Operation(start_to_close=30, retry=Retry(maximum_attempts=3))}  # plus idempotent=True
task_queue=MEM_BOUND  # where submit and compensate run, see [Task queues](#task-queues)
resend_after=30, resend_backoff=2  # waits before the engine submits again
poll_every=60, poll_backoff=2, poll_max=600  # waits between polls
```

Retries above one on a call that changes something need `idempotent=True`. The result of every call, in the
history, has a `log` with its times, worker, outcome and the lines the connector added with `ctx.note(...)`.
`telemetry(url)` gives a Temporal runtime that pushes the SDK's and the engine's [metrics](#metrics) over OTLP.
Connector errors answered as `unknown` are not failed activities for the SDK: count them with `task_call_error_total`.

Then start a worker and send inputs:

```python
# RegoEngine from temposaga.adapters.connectors.rules
engine = RegoEngine("order_payment", data=load_data("order_payment"))  # load_data from regosaga
activities = Activities(Processor(MODELS, engine), connectors, secret=reply_secret)
TEMPO = TempoConfig(app="orders")  # in an adapters/ folder: see Task queues
async with worker(client, activities, TEMPO):
    await Sessions(client, TEMPO).send_input("order-1", "input.order.details", {...})
```

Workers are versioned: nothing runs until a version of the deployment is set as current, see [Releases](#releases).
On a development machine `STAGE=dev` with `worker(..., versioned=False)` skips that.

### Task queues

Work is split by workload, so that heavy calls cannot starve rule evaluation. Queues are `<app>:<name>`:

| Activity | Default queue |
|---|---|
| workflow tasks, and `submit` and `compensate` of tasks | `general` |
| `poll`, `poll_undo`, `cancel` | `general` |
| `rules:eval`, `rules:record_data` | `cpu-bound` |

```python
TEMPO = TempoConfig(
    app="orders",
    rules_task_queue=CPU_BOUND_RULES,  # rules on nodes of their own
    queues={MEM_BOUND: QueueConfig(max_concurrent=1, max_per_second=5)},
    calls_per_session=500,
    pass_retry=900,  # seconds a failing rules pass is retried before it is reported
    otlp_url="http://collector:4317",  # then: Client.connect(..., runtime=TEMPO.runtime())
)

worker(client, activities, TEMPO)  # every queue, as in development
worker(client, activities, TEMPO, queues=[MEM_BOUND])  # memory nodes
```

A connector that needs much CPU or memory declares a `cpu-bound` or `mem-bound` queue and keeps that work off the
event loop. Rules for topology, rerouting and alerts:
[queue policy](../.xdrs/agentme-ref-rulesaga/edrs/platform/303-queues.md).

Operators use the [operations API](#operations-api), in Python, over HTTP or from the command line.

### Data

[`data` facts](regosaga/README.md#data) are the same for every session. When all of it ships as files, give it to the
engine as above: it is part of the build, and a changed file makes a new Build ID.

Values the application fetches are given by a loader, which returns them with an integer version that grows with every
change:

```python
def load():
    prices, version = price_api.current()
    return load_data("app", {"order": {"prices": prices}}), version


activities = Activities(Processor(MODELS, RegoEngine("app"), data=load), connectors, secret=reply_secret)
```

```mermaid
flowchart TD
  P[pass of a session] --> Q{worker data older than the session's?}
  Q -->|yes| R[call the loader again] --> S{still older?}
  S -->|yes| F[fail the pass, retry later]
  S -->|no| E
  Q -->|no| E[evaluate; state keeps version and a digest per fact]
  E --> C{a value changed for this session?}
  C -->|yes| H[record it in history, in pieces]
```

- The loader runs when the worker starts, which fails if it raises or the data does not match its models, and again only
  when a session has seen a newer version. A fleet therefore converges on the latest version, session by session.
- A session never goes back. To roll values back, publish the old values under a new version.
- A changed value can cancel or refund work of open sessions on their next event; `simulate --data` shows it first.
- Audit: `await Operations(...).data_used(session_id)` returns each value the session was evaluated with and since when.
  It lasts as long as the Temporal history does.
- No secrets or personal data in data: history is plain text. Data is per worker, not per customer.

### How a call runs

A pass saves the state and only names the calls: operation, task type and instance. The workflow fills in the
params, reference and key from the state before it runs the activity, so a pass stays small however large the params.

While a party answers nothing new, status queries slow down: the time between them grows from `poll_every` by
`poll_backoff` (default 2) up to `poll_max` (default ten times `poll_every`, at most an hour). New evidence or an
operator action starts again at `poll_every`; `retry` asks at once. `poll_backoff=1` keeps the time fixed. A result
sent by webhook is taken at once; a **lost** webhook is noticed up to `poll_max` late, so keep that below the
deadlines of your rules, as the example's approval task does.

What the rules conclude is checked against the catalog: derived, alarm and goal values and task params must match
their models and hold no floats. A value that does not holds the whole session with an `rule_eval_failed` issue:
nothing new is requested and **no goal is applied**, so a cancellation is not refunded until an input changes or an
operator acts. Rules of open sessions cannot be fixed in place, so keep a scenario for every rule.

### How a project is organised

One folder per aggregate holds its facts, rules, algorithms and connectors, and `tests/` mirrors it. Import `Catalog`, `TaskType` and friends from
`temposaga.app.facts.catalog`. The graph and
diagrams are not committed: `graph` writes them to `.tmp/rules-graph/<app>/`, beside the application folder.
An aggregate reads another only through published facts. Every rule, fact and attribute carries its business
meaning. See the [aggregates policy](../.xdrs/agentme-ref-rulesaga/adrs/data/203-aggregates.md), the
[rule authoring policy](../.xdrs/agentme-ref-rulesaga/edrs/application/101-rego-rules.md) and the
[example](examples/order-payment/order_payment/).

### Command line

Every command takes `--catalog module:attribute`.

| Command | Purpose |
|---|---|
| `temposaga build --rules app [--connectors module:attr]` | Write `manifest.json` |
| `temposaga lint --rules app [--connectors module:attr]` | Static checks of rules, catalog and connectors, and up-to-date build; writes nothing |
| `temposaga graph --rules app` | Write the graph and diagrams to `.tmp/rules-graph/app/` and print the folder |
| `temposaga build-id --rules app` | Print the Build IDs, to check that a hotfix image keeps them |
| `temposaga scenarios --rules app [--tests folder]` | Run the business scenarios: expected results, rule coverage, the engine against `opa` |
| `temposaga simulate --rules app --events events.json` | Try a scenario without external calls |
| `temposaga reconcile [--connectors module:attr]` | Ask providers about every open task and compare their own lists with the sessions |
| `temposaga replay --events events.json` | Deliver input events again, one by one per session |
| `temposaga show`, `explain` | Inspect a session |
| `temposaga search [--label x] [--goal g]`, `history <session>` | Find sessions; read what happened to one |
| `temposaga send`, `approve`, `settle`, `resolve`, `reopen`, `pause`, `resume`, `undo` | Act on a session |
| `temposaga stop <task> [--op submit]`, `lift <task> --rate 60`, `stops` | Hold the calls of a task and release them |

`lint`, `build`, `scenarios` and `simulate` read the data files of the application, and take `--data module:attribute`
for values it fetches.

The commands that reach Temporal also take `--app`, the `TempoConfig.app` of the application.
`temposaga lint` also runs everything `regosaga lint` checks, so one command is enough.
`lint`, `scenarios`, `graph` and worker startup need the `opa` binary; evaluation uses the configured engine, `regorus` by default.
`lint` also loads the rules in it and rejects rules that may give one fact two values. It reads no scenario: `temposaga scenarios` finds
rules that never fire and places where the engine and `opa` disagree, so run both.

### Operations API

For finding the cases of an incident, seeing what happened, and holding or resuming work. `Operations` is the
library; `create_router` puts the same over HTTP inside your application.

```python
operations = Operations(client, MODELS, TEMPO, inputs=engine.inputs, build=engine.build)
app.include_router(create_router(operations, actor), prefix="/ops")  # actor: your dependency that returns who asks
app.include_router(stripe.router(Replies(Sessions(client, TEMPO), reply_secret)))  # each connector's webhooks
```

```mermaid
flowchart LR
  APP[Your app: authentication] --> R[HTTP router] --> OPS[Operations]
  CLI --> OPS
  OPS -->|search, count| VIS[(Temporal visibility)]
  OPS -->|state, history, actions| S[Session workflows]
  OPS -->|stop, release| C[Control workflow]
  S -->|each pass reads| C
```

```mermaid
stateDiagram-v2
  Running --> Paused: pause
  Paused --> Running: resume, timers continue
  Running --> Held: call blocked by a stop
  Held --> Running: released at rate, or control lost
```

| Route | Purpose |
|---|---|
| `GET /sessions?label=&goal=&cursor=`, `/counts` | Sessions with all the labels |
| `GET /sessions/{id}`, `/history`, `/export`, `/tasks/{instance}` | State, why it waits, allowed actions, what happened |
| `POST /sessions/{id}/inputs`, `/actions`, `/preview` | Send an input; act; see the calls an action would cause |
| `POST /bulk/preview`, `/bulk` | The same action on many sessions |
| `POST /stops`, `/stops/lift`; `GET /stops` | Hold calls of a task type, release at a rate a minute |
| `GET /reindex/preview`; `POST /reindex` | Wake idle sessions so they get labels |
| `GET /health/system` | Workers and backlog of every queue, stops |

Labels look like `status:issue` (any issue), `status:paused`, `issue:call_failed`, `waiting:task.payment.charge`, `held:task.payment.charge:submit`,
`failing:task.payment.charge`, `claimed:ana`, `build:7dc07a49132a3f26` and `tag.customer_id:c-42`. Declare tags per aggregate
(`Aggregate(..., tags={"customer_id": "input.order.details.customer_id"})`), or give them with `send_input(tags=...)`.
Rules add their own by wanting `task.system.tag` with `{"tag": "order:large"}`, shown as written while wanted.
An incident is `bulk("tag", tags={"incident": "i-1"}, ...)`.

### Metrics

The engine pushes metrics over OTLP: sessions, rule evaluation, facts, tasks, signals and every connector call, each
with the labels `app` and `build_id`, which the SDK's own `temporal_*` metrics do not have. Rules add business counters
of their own.

```mermaid
flowchart LR
  E[events] --> P["rules:eval pass<br/>state before to state after"]
  P --> D[metric records]
  D -->|activity result| W["workflow<br/>replay-safe meter"]
  C[connector calls] --> O
  W --> O["OTLP collector"]
```

```rego
task contains {"name": "task.system.metric_add_counter", "item": order.order_id,
               "params": {"name": "orders_amount_minor_total", "description": "Amount of orders, in minor units.",
                          "value": order.amount_minor, "attributes": {"postage": "free"}},
               "rule": "order.count_free_postage_amount"} if order.amount_minor >= 20000
```

A counter is added once, at the first goal of the session:

```mermaid
stateDiagram-v2
  [*] --> Open
  Open --> Open: each evaluation replaces the wanted counters
  Open --> Counted: first goal, add once
  Counted --> Reopened: operator reopen
  Reopened --> Counted: goal again, nothing added
```

- Get a runtime with `telemetry(url)`; it sets the histogram buckets and the resource attribute `instance`.
- `simulate` returns the counters as `rule_metrics`, and a scenario may expect them under `expect.metrics`.
- Attributes are literals, so the number of series stays small. Write one rule per value to split by a fact.
- Counts are for monitoring, not billing: a killed worker can lose some, and a retried workflow task can count twice.

`instance` tells worker processes apart, but a collector does not make it a label by itself. Without this, the series of
two workers collide:

```yaml
# OpenTelemetry collector
exporters:
  prometheus:
    endpoint: 0.0.0.0:8889
    resource_constant_labels:
      included: [instance]
```

```yaml
# Prometheus, so that the scrape target does not replace `instance`
scrape_configs:
  - job_name: rulesaga
    honor_labels: true
    static_configs:
      - targets: ["collector:8889"]
```

See the [system tasks](../.xdrs/agentme-ref-rulesaga/edrs/application/103-system-tasks.md) and
[metrics](../.xdrs/agentme-ref-rulesaga/edrs/operations/403-metrics.md) policies.

```python
found = await operations.search(["tag.customer_id:c-42", "issue:call_failed"])  # items, next
await operations.stop("task.payment.charge", actor="ana", ops=["submit"], reason="provider down")
await operations.lift("task.payment.charge", actor="ana", rate=60, ops=["submit"])  # 60 sessions a minute
```

What to know:

- There is **no authentication or masking**. Your application protects every route and names the actor.
- **Sizes are limited.** A party's reply is trimmed, never refused; an `external_id` over 400 characters is shortened, so your
  connector cannot use it, and raises a `reference_cut` issue with the original (up to 5,000 characters). Operator
  and source requests that are too long, or not valid text, get a 422.
- **A busy session refuses inputs.** With about 5 MB waiting or recorded, `send_input` raises `SessionBusyError`
  (429 over HTTP): send the same input again later, with the same `event_id`. Signals sent without the library are
  not checked. `make test-stress-attack` replays the floods and hostile requests this protects against.
- **Workers register the search attributes** `SrGoal` and `SrLabels`, and do not start when they cannot. On a test
  server without search, pass `search_attributes=False` to both `worker` and `Sessions`.
- Temporal is the only store: finished sessions, and older runs of long ones, disappear after the namespace
  retention. `history` says when it is cut off.
- A **paused** session records events, evaluates rules and asks for the status of sent calls, but invokes nothing,
  cancel or undo, and its deadlines stand still.
- A **stop** takes effect within 5 seconds; calls already dispatched finish. If the control workflow cannot be
  read, **sessions run as if there were no stop**, and `stops` reports `readable: false`.
- **`undo`** compensates one task of a session that already reached its goal, and keeps the goal. It works while the
  session is still open (within its late window, or with an issue), and is refused when the effect cannot be undone or
  another task built on it still stands. Before a goal, change the facts instead: the rules would only ask for the task
  again. `operations.act("o-1", "undo", actor="ana", instance=...)`
- **A completed session is never opened again.** A payment or failure reported after it completed, and not recorded by
  it, is kept as an issue of `<session>.late` for a person. Every mutating task states `late_window`, how long its
  session waits before closing.
- Bulk actions never approve, settle, resolve, reopen or undo. Manual overrides of facts and outcomes are not supported.

See the [operator actions policy](../.xdrs/agentme-ref-rulesaga/edrs/operations/402-operator.md).

### Goals

A session ends with one goal. Give each a distinct `priority`: if several hold in the same pass, the lowest number
wins. Put variations of an ending in the goal's `model`, which the rule fills through `value`, instead of adding goals.

### Releases

Every session is pinned to the Temporal Build ID it started on, and `build` computes that ID into `manifest.json`
from everything that can change how a session is processed. A new release runs beside the old one; old sessions
finish on the old workers.

```mermaid
flowchart LR
  A[App files: rules, data files, models, helpers] --> B[build in manifest.json]
  C[Catalog declarations] --> B
  L[Library: workflow, state and rule evaluation code] --> B
  X[adapters/ and fetched data] -. excluded .-> B
  B --> W[Session worker Build ID, pinned]
  K[Library control code] --> Q[Control worker Build ID, auto-upgrade]
```

```mermaid
sequenceDiagram
  participant P as Your pipeline
  participant T as Temporal
  participant V1 as Workers, old build
  participant V2 as Workers, new build
  P->>V2: deploy
  P->>T: ramp, then set current
  T->>V2: new sessions
  T->>V1: open sessions
  P->>V1: shut down once drained
```

| You change | Build ID | What to do |
|---|---|---|
| `payment/rules/collection.rego`, facts, tasks, helpers, the library | new | deploy beside the old workers, then make it current |
| `approval/data/limits.json` or a data model | new | deploy beside the old workers; open sessions keep the old value |
| values the data loader returns | same | publish a newer version; open sessions use it on their next event |
| `payment/adapters/connectors/stripe.py` | same | replace the workers of that version |
| `acceldata-regorus`, `regopy`, `opa`, `pydantic`, `temporalio` versions | same | treat as a hotfix: it reaches open sessions |

```bash
temposaga lint --catalog order_payment.models:MODELS --rules order_payment   # fails on a stale manifest
temporal worker deployment set-ramping-version --deployment-name rulesaga --build-id <build> --percentage 10
temporal worker deployment set-current-version --deployment-name rulesaga --build-id <build>
temporal worker deployment set-current-version --deployment-name rulesaga-control --build-id <control>
temposaga build-id --catalog order_payment.models:MODELS --rules order_payment   # in a hotfix image
```

Key decisions:

- Both deployments, the one of the sessions and `-control`, need a current version, or they get no work.
- A worker refuses to start when its files differ from `manifest.json`. Ship the whole application folder.
- Unversioned workers (`versioned=False`) start only when `STAGE` begins with `sbx`, `dev` or `tst`.
- A defect in rules or workflow cannot be hotfixed: release a new version, and handle sessions on the bad one with
  stops and operator actions.
- Keep the workers of a version running until Temporal reports it drained. Finished sessions need no workers.
- Keep reply contracts stable. When the data of a request differs between versions, convert it in front of the engine:

```python
build = await sessions.build_id_of(order_id)  # None for a new session, or one no worker has taken yet
await sessions.send_input(order_id, "input.order.details", to_format_of(build, request))
```

Temporal 1.29.1 or newer is required. Details:
[releases policy](../.xdrs/agentme-ref-rulesaga/edrs/platform/302-releases.md),
[evaluation policy](../.xdrs/agentme-ref-rulesaga/adrs/application/102-evaluation.md).

### Test what you plug in

`temposaga.testing` has `check_step_function(task_type)`, `check_connector(connector, context)` and
`check_undo(connector, context, happen=...)` for cancel, compensation and `list_effects`.

`make test` runs the fast tests. `make test-integration` runs those that need a real Temporal server.
`make test-stress` runs
[the stress tests](temposaga/tests_stress/README.md), which try to break the engine and check that no effect is repeated or
lost and no session waits unreported, and [those of the engine](regosaga/tests_stress/) on its own limits. They must
pass before a release. `make test-stress-engines` and `make test-stress-huge` take longer: the rules alone in
`regosaga`, and the large applications also as sessions in `temposaga`.

A connector may also implement `list_effects(since)`, as the example's `PaymentProvider` does.

## When a provider misbehaves

The engine never guesses. It stops sending, keeps the session open and shows an `issue.<aggregate>.<name>` item with the
idempotency key, the provider's reference, the last answers with time and message, and the problem:

| The provider | Problem shown | The engine meanwhile |
|---|---|---|
| reports a payment as done and as failed | `contradictory_answers` | keeps it as paid; rules can hold the next step on `issue.<aggregate>.<name>` |
| reports a refund as done and as refused | `compensation_failed` | waits for an operator |
| confirms a call or refund, then does not know it | `forgotten_by_party` | keeps asking, does not send again |
| denies a call or refund `max_sends` times (10) | `never_arrives` | keeps asking, does not send again |
| returns an earlier, replaced effect for a new call | `reference_reused` | keeps it as paid, waits for an operator |
| reports a payment as done and as failed, and the order is then cancelled | `contradictory_answers` | asks the status before any refund |
| reports a second effect, or other content for the same one | `duplicate_reply`, `reply_changed` | uses the first answer |
| sends a reply that is unreadable or above `max_reply_bytes` | `invalid_reply` | counts the effect, does not use the reply |

An answer that is wrong but never contradicted cannot be seen from inside: "refunded" without a refund closes the
session. Only the comparison with the provider's own list finds it: run
`temposaga reconcile --connectors <module>:<connectors> --since 48` daily.

## Limits

- Load figures exist for one machine only, see [Load](#load). State travels through each evaluation: above 1 MB no new
  task is requested, above 1.2 MB no new input or reply body is stored, and one event may have 400 KB. Cancels and
  refunds still run.
- `reconcile` reads running sessions one by one. Reports over many sessions are label counts and searches only.
- After a restore, tasks created after the backup are only found when their connector has `list_effects`.
- Not tested against a real payment provider or a production Temporal cluster.
- Not provided: personal data store, read projection. Each has an entry in [TODO.md](TODO.md).
- A state above the cap holds new tasks until the case ends; settled tasks are not pruned.
- Idempotency keys contain the id of the first event. Use a new event id when a business id is used again after
  Temporal's retention expired.
- When inputs can overtake each other, send `sequence`; without it the last arrival wins.
- Irreversible actions cannot be undone; declare them `irreversible`.

## Restore a backup

1. Restore Temporal and start all workers with `Activities(..., frozen=True)`. They send nothing and ask providers
   for the status of every open task.
2. Run `temposaga reconcile --connectors <module>:<connectors> --since <hours since the backup, with margin>`.
   What the providers list and the sessions lost is taken up again, to be undone.
3. Deliver the input events since the backup again, with their original ids:
   `temposaga replay --events events.json`, a list of `{"session", "name", "value", "event_id"}` in order.
4. Run `reconcile` until `unchecked` is empty, check `types_without_list` by hand, then start workers without
   `frozen`.

## Load

`make benchmark` takes about a minute. On one laptop with 8 cores, one worker and the Temporal development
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
- A rule that joins or groups items without a key needs time that grows with the square of the items: 1,000 items
  take over a second. Split larger cases into several sessions.
- 300 sessions started at once reached 28 to 34 payment requests per second. Reading 1,000 open sessions one by one,
  as `reconcile` does, takes 15 to 20 seconds.

## Release

Set the same version in `regosaga/pyproject.toml` and `temposaga/pyproject.toml`, also in the
`regosaga==<version>` dependency of the latter, and push the tag `rulesaga/<version>`. The workflow runs
`make test-integration` and `make test-stress` and stops if either fails, then publishes to PyPI with trusted publishing, which must be configured
once on PyPI for each of the two packages, with this repository, workflow `publish-rulesaga.yml` and environment `pypi`. A version with
`rc` or `dev`, such as `0.2.0rc1`, goes to TestPyPI instead; that needs the same setup there with environment
`testpypi`.
