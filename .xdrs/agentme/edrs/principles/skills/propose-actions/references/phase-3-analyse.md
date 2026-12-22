# Phase 3: Analyse

Goal: turn the clusters into actions, one root cause per action, with every pending finding in exactly one action.

## Group by root cause

1. Start from the clusters of `.work/candidates.json` (by `cluster_by`, default support group, type and resource). A cluster is a proposal: split it when its findings need different changes, merge clusters when one change closes them all.
2. Findings of different support groups never share an action. Findings of a sensitive type (`sensitive_types`) only share an action with other sensitive findings.
3. Scope of the detail: investigation, grounding and writing are expensive, so detail only the clusters with `suggested_detail: true` (the first `detail_top`, 3, by priority) unless the user already said how many or which (all, a number, or a criterion such as a group, a colour, a finding type or cluster numbers); then follow the user. Do not ask before this step; the closing question of phase 5 asks for more. Every other cluster is still an action but is not investigated, grounded or written: do not read records, code or attachments for it and write no action for it. `build --placeholders` lists it as `[NEEDS REFINING]` with its findings, and `refine` details it on request.
4. Order the work by urgency (severity and target date together), then by severity; the script orders the plan.

## Write the actions

Each action follows [analysis-schema.md](analysis-schema.md) and the caps of the config (defaults in SKILL.md). Write them to a JSON file in the OS temp dir or `.work/` (one action, an array, or `{ "executive_summary": "...", "actions": [...] }`) and send them:

```
npx -y tsx@4.23.15 src/adapters/cli/upsert-action.ts --out-dir <run-dir> --file <file>
```

- A key that already exists is updated; a new key is inserted. The batch is all-or-nothing: on `REJECTED: nothing was saved`, fix every listed reason and send it again.
- The command prints `saved: N action(s), M in the plan; K pending finding(s) not covered yet`.
- Do not set `severity`, `urgency`, `target`, `sensitive`, `change` or `changelog`; `build` computes them.
- Add `depends_on` (keys of other actions) only when an action cannot start before another finishes; effort in days with `effort_confidence`; `can_team_do_it` and `doubts` (<40 and <30 words) when the support group may lack the capability.
- The plan summary `executive_summary` (<79 words) says what the plan achieves, what comes first and what is research.

## Done when

`upsert-action` exits 0 for every batch and the detailed clusters are covered.
