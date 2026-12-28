# Phase 1b: Match a previous plan (reruns)

Goal: on a rerun, reuse the actions of the previous plan instead of studying them again. Only the findings that fit no previous action go on to phases 2 and 3. Skip this phase when there is no previous plan or the user did not confirm it.

## Run

```
npx -y tsx@4.23.15 src/adapters/cli/match.ts --out-dir <run-dir> [--previous <actions.json|run-dir>] [--new <producer:key,...>] [--redo <action-key,...>]
```

- `--previous` is explicit: the `previous-candidate:` line of phase 1 is only a proposal, and `match` never reads a previous plan the user did not confirm. Without it nothing is reused.
- The previous actions come from its `.work/analysis.json` (else its `actions.json`, with the computed attributes removed) and its findings from its `.work/candidates.json`. Without that file findings fit by key only and `match` warns.
- `--new` takes pending findings (`producer:key`) that must not join an action even if they fit one: the agent uses it after a `review:` line, to split them into a new action.
- `--redo` takes keys of previous actions that must be studied again from scratch: they are not carried, and `check` fails until they are written again.
- `match` can be repeated with other flags until the first `upsert-action`; afterwards it exits 2 so that the work is not lost.

## How findings fit

1. By key: a pending finding that a previous action lists stays in that action.
2. Else by the same `support_group`, `type` and `resource` as the findings of one previous action: it joins that action. A finding with none of the three never joins by this rule.
3. Else it is new and follows phases 2 and 3.

For each previous action `match` writes a verdict in `.work/match.json`:

| Verdict | When | What to do |
| --- | --- | --- |
| `unchanged` | Same findings, same severity, state and target date | Nothing; it is carried as is |
| `update` | Findings added or removed, or their severity, state or target date changed | Patch the text (below); the plan marks it `[UPDATED]` |
| `gone` | None of its findings is pending any more | Dropped; the plan lists it as no longer pending |

A zero-finding action (an owner or research action) is carried while a carried action depends on it. A carried action that depended on a gone action is listed for a patch.

## Patch the text

For each key of `pending_patch` in `match.json` (printed as `patch:` lines) make a small change, not a new analysis:

- Edit only the sentences that name the findings that were added or removed: the executive summary, `details`, the grouping reasoning, the elements and the steps that count or list them.
- Keep the core: key, title, kind, root cause, how-to guides, context map, sources and effort stay as they are, unless a removed finding makes a statement false.
- Send it with `upsert-action`; the key is the same. `check` fails while a carried action in `pending_patch` was not sent.
- When the added findings change what the action is about, do not rewrite it: split them with `match --new <findings>` so they get their own action (the `review:` lines flag an action where more than half of the findings are new). Fewer findings never flag.

## Budget

`detail_top` counts every detailed action, reused ones included: `to_detail = max(0, detail_top - reused)`. Reused actions are never demoted to a placeholder. `.work/match.json` `detail_clusters` lists the clusters of new findings to detail; the others are listed as `[NEEDS REFINING]`.

When fewer than half of the previous findings are still pending, `match` prints a `warning:` and the run goes on.

## Output

`match:` (counts of unchanged, update and gone, and the new findings), `budget:`, the `patch:`, `review:` and `warning:` lines and `details:` (the path of `.work/match.json`). The carried actions are written to `.work/analysis.json`.

## Done when

`.work/match.json` exists, every `patch:` key was sent with `upsert-action`, and the new findings are the only ones left to study.
