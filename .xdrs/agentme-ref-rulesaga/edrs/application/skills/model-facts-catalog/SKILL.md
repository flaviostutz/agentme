---
name: model-facts-catalog
description: >
  Derives the facts catalog, task contracts and goals of a business process for a stateful rules engine. Use when modelling a new process or adding facts and external tasks.
metadata:
  author: agentme
  version: "4.2.0"
  updated: 2027-01-01
---

## Overview

Turn a description of a business process into catalog code that lint and the engine accept. Follows
[agentme-ref-rulesaga-adr-policy-201](../../../../adrs/data/201-facts.md),
[agentme-ref-rulesaga-adr-policy-202](../../../../adrs/data/202-catalog.md),
[agentme-ref-rulesaga-adr-policy-203](../../../../adrs/data/203-aggregates.md) and
[agentme-ref-rulesaga-adr-policy-101](../../../../adrs/application/101-task-saga.md).

### Inputs

#### Required
- Description of the business process.

#### Optional
- Existing aggregate `facts.py` and `tasks.py` files and `models.py`.
- Sample payloads of inputs and replies.

### Outputs

#### Contents
- Catalog code and a list of open questions.

#### Changes
- `<app>/<aggregate>/facts.py`, `<app>/<aggregate>/tasks.py` and `<app>/models.py`.

### Halt Conditions
- No process description.
- Whether an action can be undone is still unknown after asking.

### User Interaction
- Ask for each unknown effect type, key fact, goal keep list and unclear aggregate boundary.

### Runtime Requirements
- Project created by the create skill or using the library.

## Instructions

The API is in `temposaga.app.facts.catalog`; follow the
starter `order_payment/` folder shipped with
[create-rulesaga-engine](../create-rulesaga-engine/SKILL.md) and assemble `MODELS` in `<app>/models.py` with
`Catalog.from_aggregates`. Each `<aggregate>/facts.py` has `AGGREGATE = Aggregate(name, facts=..., goals=...)`. Task types and their params and reply models go in `<aggregate>/tasks.py` as `TASKS`, and `models.py`
attaches them with `replace(<aggregate>.AGGREGATE, tasks=<aggregate>_tasks.TASKS)`. Every entry takes `description` (6 to 49 words), and every model attribute is declared with
`attribute(description)`. Mark what other aggregates read with `published`.

- `FactType(name, model, keyed)` for `input`, `derived`, `alarm` and `timer` facts
- `Aggregate(name, data=<Root>)` for `data` facts: one root model per aggregate, one attribute with its own model per
  fact, optional ones defaulting to `None`
- `TaskType(name, effect, mode, key_facts, reply_model, compensation, on_change, supports_poll, supports_cancel,
  supports_compensate, idempotent, task_queue, operations, resend_after, resend_backoff,
  poll_every, poll_backoff, poll_max, visibility_delay, late_window, dispatch_delay, max_age, allows_upstream_undo_first, llm, gates, human, params_model)`
- `Goal(name, keeps, priority, model)`; `Catalog(facts, tasks, goals)`

Rules to get right:

- `key_facts` are full paths such as `input.order.details.amount_minor`, with `{item}` for per-item values. A wrong path
  only fails at evaluation time.
- Validation is strict: JSON strings are rejected for `date`, `Decimal` or `Enum` fields. Use `str`, `int`,
  `bool` and `Literal`.
- `on_change` (`correction` or `approval`) is the choice for irreversible tasks.
- An effect that becomes permanent later is reported by the connector with `final=True`. `late_window` is how long a
  finished session still waits for late replies before it closes for good; every mutating task must state it, 0 allowed.
  Ask how long the party can still take a payment back or report late, since later news only raises an issue.
- A person's decision is a task with `effect="read_only"` and `human=True`.
- Dependencies between tasks are not declared: the build derives them from the rules.
- `allows_upstream_undo_first=True` lets the tasks before this one be undone without waiting for it. Set it only when the
  user says that effect may remain after they are undone; never assume it.
- `TaskType` defaults are permissive (`mutating`, undo supported). State each one you assumed, and never write a
  goal with an empty keep list just because the description does not say what it keeps: ask, or leave it out.

Whether an action can be undone is always the user's answer, even when it seems obvious: ask it as an open
question ("can this be undone?") before writing its effect.

First find the aggregates: the business entities that each keep their own facts consistent. Give each fact one
owner, and connect aggregates through as few facts as possible, preferably one that states a conclusion.

1. List what configures the rules and is the same for every case (`data`: price tables, limits, roles), what arrives
   unrequested for one case (`input`), what is asked from outside (`task`, with its `reply`), what is
   concluded (`derived`, `alarm`), deadlines (`timer`) and how a case ends (`goal`).
2. For every task decide, asking when the description does not say:
   - effect: `read_only`, `mutating` or `irreversible`
   - key facts: which values make an earlier result wrong when they change
   - compensation: `auto` or `approval`; whether the provider answers at once (`mode="sync"`) or later (`"async"`), and supports poll, cancel and undo
   - for `irreversible`, `on_change`: send a `correction` or wait for `approval`. Never leave the default; while unanswered write `approval`
     and list it as an open question
   - poll interval and its longest value (`poll_max`, below the deadlines that wait for the task), late window, maximum age
   - `llm` with `gates`, or `human`
3. For every goal ask which task types keep their effect. All others are cancelled or compensated. Ask which goal
   wins when two hold at once and give each a distinct `priority`, lowest first; never choose the order yourself.
   Model variations of an ending, such as free postage, as attributes of one goal's `model`, not as more goals.
4. Write pydantic models with stable business ids and integer money in minor units. Reference personal data by
   id; never put names, documents or addresses in facts, and never secrets or personal
   data in `data`, which is recorded in plain text.
5. Items that repeat are a map in an `items` attribute, never an array, keyed by business id (`A-Z a-z 0-9 _ -`, at most
   64 characters). A date the rules compare with is a business `input` or `data`; there is no clock. For data that ships
   with the rules, write `<aggregate>/data/<fact>.json` and ask for its values; do not invent them.
6. When rules exist, run `temposaga build --catalog <app>.models:MODELS --rules <app>` and then `lint` with the
   same options. Rules written for another catalog, such as the starter's, fail until rewritten: report that; do not add their facts back.

7. Write descriptions in the business's own language, and explain any business term in the name they describe. Each
   attribute description says why the value matters to the business and to the customer. Ask what a term or an
   attribute means to them when it is not stated; do not invent it.
8. Write one scenario per main path in `tests/<app>/<aggregate>/`, and enough of them to make every rule fire.

9. Declare only what rules use: every fact, task and publication needs a reader, and every task a connector registered for `--connectors`.

Report the open questions that are still unanswered; do not fill them with guesses.

## Examples

- "Model the facts of a travel reimbursement: an employee submits receipts, a manager approves, finance pays."
  gives input, task, goal and timer entries plus questions such as whether a payment can be reversed.

## Edge Cases

- A reply that is a list (quotes, documents): one item per business id.
- A process with no external action needs no task types, only derived facts and goals.

## Anti-Patterns

- **Mistake:** Modelling a command such as `cancel payment` as a task.
  **Why it happens:** The process description says it that way.
  **Instead:** Declare only the wanted effect; cancel and compensate come from its contract.
- **Mistake:** Using one large fact for a whole case.
  **Why it happens:** It mirrors the form or database row.
  **Instead:** Split by what changes together and what rules react to.
- **Mistake:** Choosing `mutating` for a sent email or signed contract.
  **Why it happens:** Most tasks are mutating.
  **Instead:** Use `irreversible` and decide between correction and approval.
