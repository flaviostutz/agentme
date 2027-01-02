---
name: diagnose-session
description: >
  Explains why a session of a stateful rules engine is stuck or behaved as it did, and proposes operator actions. Use for stuck cases, unexpected charges, refunds or missing tasks.
metadata:
  author: agentme
  version: "3.2.0"
  updated: 2027-01-01
---

## Overview

Read a session's facts and task evidence and explain it. Follows
[agentme-ref-rulesaga-edr-policy-401](../../401-operations.md) and
[agentme-ref-rulesaga-adr-policy-101](../../../../adrs/application/101-task-saga.md).

### Inputs

#### Required
- Session id, or a saved session report.

#### Optional
- Temporal address; default `localhost:7233`.
- The user's question.

### Outputs

#### Contents
- Cause, evidence and proposed action, under 200 words.

#### Changes
- Operator events, stops and releases, only after explicit approval.

### Halt Conditions
- Session not found.
- Evidence does not show the cause.

### User Interaction
- Ask before any `approve`, `settle`, `resolve`, `reopen`, `undo`, `pause`, `resume`, `stop` or `lift`.

### Runtime Requirements
- Library installed.
- Access to the Temporal service.

## Instructions

With a saved report, explain from it and skip steps 1 and 2; say what is missing. Add `--address`, `--namespace`
when the service is not the local default, and
`--app` with the `TempoConfig.app` of the application to every command. To find sessions, run
`temposaga search --catalog <app>.models:MODELS --app <app> --label status:issue`, or with labels such as
`tag.customer_id:c-42`, `issue:call_failed`, `status:paused` or `held:task.payment.charge:submit`.
`temposaga history <session>` shows each fact change with its cause, and the calls made.

1. Run `temposaga show <session> --catalog <app>.models:MODELS`. Start from `summary.stuck`.
2. For each task involved run `temposaga explain <session> <instance> --catalog <app>.models:MODELS`.
   Issue and lifecycle keys are `task.<aggregate>.<name>:<instance>`; pass only `<instance>`.
3. Explain from the evidence. An issue item holds what the provider needs to find the case: `key`, `external_id` and the
   latest answers with `at` and `detail`. Name them in the proposed action:

| What you see | Meaning | Action |
|---|---|---|
| `partial_effect` | only part of the effect happened and no more will | read the output and the party; `approve --instance <id>` accepts the part, `undo --instance <id>` reverses it |
| `outcome_unknown` | a call may have happened | wait for status polls; check the provider |
| `failed` | the provider refused or did not apply a wanted task | change the input or rules, or `resolve` to ask again (after a goal, to accept the failure) |
| `compensation_failed`, `next_step: escalate` | the undo was refused, so the effect still stands (for a payment, the money is still held) | fix at the provider, then `settle`; `resolve` does not close it |
| `committed_effect_kept` | past the point of no return | handle by hand, then `resolve` |
| `contradictory_answers` | reported both as done and as failed, for example a bounced payment | check it at the provider: `resolve` when the effect stands, `settle` when it does not (rules then ask again) |
| `forgotten_by_party`, `never_arrives` | the provider confirmed a call and now denies it, or denied it too often; nothing more is sent | check by key at the provider: `approve` sends once more, `settle` closes a task that is no longer wanted |
| `reference_reused` | the provider returned an earlier effect, maybe already undone, for a new call | `settle` when the new effect does not exist, else `resolve` |
| `reply_changed` | later content differs from what the rules used; `fields` names it | `resolve` to keep the first, `settle` to ask again |
| `keeps_coming_back` | the task was recreated too often in a day without any new input, usually a rule that drops its own result | `approve` sends once more; fix the rule for new sessions |
| `rule_activity_failed` | the rules pass could not run for 15 minutes (`pass_retry`); events are kept and retried every 5 minutes | read `detail`; nothing to resolve |
| `quarantined` | one event could not be recorded; `original` holds it | fix, let the source send it again with the same id, then `resolve --instance <event id>` |
| `input_not_stored`, `state_size_over_cap` | the session is too large for more content | store bodies elsewhere and send references; new tasks wait, cancels and refunds still run |
| a task with reason `found again after it was lost` | a restore forgot it and it was found at the provider; the engine undoes it | check that the undo succeeded |
| `duplicate_reply`, `invalid_reply` | a second effect, or a reply that cannot be read | check the provider or fix the connector, then `resolve` |
| `effect_after_settlement`, `undone_while_wanted` | the provider did something after an operator settled, or undid a wanted effect | correct at the provider, then `resolve` |
| a kept task that never answers after the goal | nobody will close it | get proof, then `settle` |
| `next_step: wait_approval` | the engine holds a send or undo for an operator | `approve` |
| a pending `task.approval.review` or other human task | waits for that person's reply | nothing; `approve` does not answer it |
| `overdue task`, `overdue cleanup` | older than the task's maximum age | chase the party |
| `rule_eval_failed` | rules cannot run | read `detail`; it is tried again every 5 minutes |
| `call_failed` | a connector call raised; `detail` holds the exception | fix the adapter or the party; it clears at the party's next answer |
| `input_after_seal` | an input changed after the case ended | `reopen`, or `resolve` to ignore |
| dead end | the rules do not cover this state | handle by hand (`settle`, stops); `reopen` alone changes nothing |
| goal value lists `overrode` | several goals held at once and the lowest priority number won | nothing, unless the business wants another order |
| `frozen: true` | workers run frozen after a restore; `unchecked` lists tasks whose provider has not answered yet | run `temposaga reconcile` until `unchecked` is empty, then start workers without the freeze |
| `reference_cut` | the party's reference was over 400 characters; `full_external_id` has the original, the connector gets a short one | check poll, cancel and refund by idempotency key at the party, fix the party or connector, then `resolve` |
| `more_rejected` | over 100 messages were rejected; only the count of the rest is kept | fix the source, then `resolve --instance more` |
| `invalid_input`, `unknown_instance`, `<action>_rejected` | a message or command was not accepted | read it, then `resolve --instance <event id>` |

A rule, task definition or workflow fix does not reach an open session: it stays on the build it started on. Only a
connector fix can, as a hotfix under the same Build ID
([agentme-ref-rulesaga-edr-policy-302](../../../platform/302-releases.md) rules `04` and `05`).

When the goal was reached and one effect is wrong (a duplicate), `undo --instance <instance>` compensates it; undo
what depends on it first. Before a goal, correct the facts instead.

For one broken provider, `temposaga stop task.<aggregate>.<name>` holds its calls and `lift task.<aggregate>.<name> --rate <n>`
releases them; a paused or held session is not reported as stuck.

Rules read the data of the application too. `show` lists under `sources` which rules gave each conclusion. To see which
data values a session was evaluated with and since when, call `Operations.data_used(<session>)` from the library; there
is no command for it. A `rule_activity_failed` naming an older data version means a worker could not load data at least as new as
the session already used: fix what the application loads it from, or publish older values under a new version.

4. Before `settle`, get proof from the provider (refund reference, statement); `settle` records that no cleanup remains.
5. Do not print personal data beyond what the question needs.
6. After approval run the command with `--instance <instance> --evidence "<proof>"` (`reopen` needs neither).
7. Show the session again. A command prints an event id even when rejected: check that no `<action>_rejected`
   item appeared. A completed session rejects every command and is never opened again.

A session named `<session>.late` holds an effect or failure that was reported after `<session>` completed, or after its
state was gone. Nothing is done about it automatically: undo or repeat it at the provider by hand, then
`resolve <session>.late --instance <instance>`.

## Examples

- "Why is order-42 still open?" shows the refused refund, what to check and the `settle` command.

## Edge Cases

- A completed session is healthy even with retired tasks in its history.
- Unchanged pending status is normal until the task's maximum age.

## Anti-Patterns

- **Mistake:** Settling to make a session finish.
  **Why it happens:** It clears the alert.
  **Instead:** Settle only with proof from the provider.
- **Mistake:** Sending the payment again by hand.
  **Why it happens:** The request shows no answer.
  **Instead:** Unknown is not failed; the engine polls with the same key.
- **Mistake:** Explaining from current rules only.
  **Why it happens:** The rules are at hand.
  **Instead:** Use the instance's recorded rule id and read that rule in the release that serves the session.
