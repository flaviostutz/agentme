# Phase 3: Analyse

Goal: turn the clusters into actions, one root cause per action, with every pending finding in exactly one action.

## Group by root cause

0. After `match` (a rerun), `.work/analysis.json` already holds the reused actions: do not rewrite their core. Patch the text listed in `pending_patch` as in [phase-1b-match.md](phase-1b-match.md#patch-the-text) and write only the clusters of the new findings.
1. Start from the clusters of `.work/candidates.json` (by `cluster_by`, default support group, type and resource). A cluster is a proposal: split it when its findings need different changes, merge clusters when one change closes them all.
2. Findings of different support groups never share an action. Findings of a sensitive type (`sensitive_types`) only share an action with other sensitive findings.
3. Split by team (rule 09 of [agentme-edr-021](../../../021-findings-and-actions-standard.md)): when the root cause is fixed by another team than the one of the findings, write two actions, never one action with a "request X" step:
   - a `fix` action in the team that owns the root cause, with `findings` empty when that team has none of its own;
   - a `monitor` action in the team of the findings, with `depends_on` the fix, the findings it closes and, as its steps, how that team confirms the change was done and then integrates, tests and deploys it.
   A team is known (omit `team_status`) only when its name is the support group of a finding, is named by the user or is a team of the grounding sources; otherwise invent a stable role-based name (for instance "Platform KMS Team", never a person), set `team_status: proposed` and reuse the name of the previous plan when the cause is the same. A proposed team is not published: its request is appended to the check task of the finding's team. The fix of a proposed team depends on a `research` action (in the team of the findings, with no finding of its own) whose steps find the real owner (code owners, the service catalog, the platform's documented request queue) and the first contact to ask; `check` rejects a proposed fix without it.
   Distribute the work with the `context_map` of phase 2: one `fix` per team (one per platform) that must change something, each listing in its `work_split` only its own work and asking the platform only for the services it documents (`provides`); the `monitor` lists the full split and depends on all of them. A platform whose `provides` is `not_available` gets the smallest documented change, and the `monitor` gets a doubt (`doubts`).
   A documented review, intake or approval step owned by another team is its own action of that team, and the action that it gates depends on it (`depends_on`); a step of the team's own policy stays a note in the steps.
   The `monitor` carries a `team_request` for each fix team: `how_to_ask` (the request in your words), `channel` (a team or role channel, never a person), `required_info` and the `sources` the instructions come from. When no way to contact the team is documented, write `found: false` and nothing else; the report then says "How to contact the team was not found."
4. Scope of the detail: investigation, grounding and writing are expensive, so detail only the clusters with `suggested_detail: true` (the first `detail_top`, 1 by default, by priority; reused actions of `match` count in it) unless the user already said how many or which (all, a number, or a criterion such as a group, a colour, a finding type or cluster numbers); then follow the user. Do not ask before this step; the closing question of phase 5 asks for more. Every other cluster is still an action but is not investigated, grounded or written: do not read records, code or attachments for it and write no action for it. `build --placeholders` lists it as `[NEEDS REFINING] <type> <label>` (or `[NEEDS REFINING] <text>`) with its findings, and `refine` details it on request, with the hints of its findings in `.context.json` when they exist.
5. Order the work by urgency (severity and target date together), then by severity; the script orders the plan.

## Write the actions

Each action follows [analysis-schema.md](analysis-schema.md) and the caps of the config (defaults in SKILL.md). Write them to a JSON file in the OS temp dir or `.work/` (one action, an array, or `{ "executive_summary": "...", "actions": [...] }`) and send them:

```
npx -y tsx@4.23.15 src/adapters/cli/upsert-action.ts --out-dir <run-dir> --file <file>
```

- A key that already exists is updated; a new key is inserted. The batch is all-or-nothing: on `REJECTED: nothing was saved`, fix every listed reason and send it again.
- The command prints `saved: N action(s), M in the plan; K pending finding(s) not covered yet`.
- Do not set `severity`, `urgency`, `target`, `sensitive`, `change` or `changelog`; `build` computes them. Never edit `actions.json`, `chat.md` or `actions.md` by hand: `upsert-action` and `build` are the only writers; change the analysis and send it again.
- When the analysis is delegated to a sub-agent, its prompt is all it knows: put in it the full `word_caps` of the config (defaults in SKILL.md; links are not counted), `max_effort_days`, that every step of a `grounded` or `partial` action needs a source and every source path must exist in the workspace, and the paths of this file, [analysis-schema.md](analysis-schema.md) and [phase-2-ground.md](phase-2-ground.md) to read first. Without them each rejected batch costs a fix and a resend.
- Make each step doable without searching: put in the step the exact command, setting or value the source states (for instance `openssl x509 -in <file> -noout -enddate`, `minimum_protocol: TLSv1.2`), never "see the guide" alone, and give in `affected_elements[].where` the file path (with the line or key when the source gives it). A value that no source states is not invented: the step says what to look up and where.
- Add `depends_on` (keys of other actions) only when an action cannot start before another finishes; effort in days with `effort_confidence`; `can_team_do_it` and `doubts` (<40 and <30 words) when the support group may lack the capability.
- The plan summary `executive_summary` (<79 words) says what the plan achieves, what comes first and what is research.
- Every action carries `complexity`, `complexity_confidence` and `complexity_reasoning` (<40 words), evaluated as below.

## Evaluate the complexity

`complexity` says how much care the action needs, so the plan can show whether a more senior person or more reviewers should take it. It is `low`, `medium`, `high` or `critical`, the combination of three things, each read from the sources, the code and the context map of the action, never guessed:

1. **Difficulty:** how many steps, files, components and teams, and how well the references document the change (a grounded, single-team change with a command in the guide is easy; a partial or undocumented one is not).
2. **Impact of a mistake:** what breaks and for whom if the change is wrong (a payments path, shared platform, data loss, a security control, no rollback, no way to test before production).
3. **Chance that something goes wrong:** the size of the context and what is unknown (many consumers, `doubts`, `not_available` items, a platform or team never worked with, steps in different teams that must happen in order).

The rating follows the worst of the three, and the reasoning names the one that decides it:

| Rating | Meaning | Who |
| --- | --- | --- |
| `low` | Easy and documented, a mistake is cheap and easy to undo | Anyone, including a junior |
| `medium` | Some unknowns or a visible impact, a mistake is recoverable | A regular engineer, reviewed |
| `high` | Hard, wide or hard to undo; a mistake affects users or other teams | A senior, with a second reviewer |
| `critical` | Hard and a mistake is severe or irreversible (money, security, data, availability of a core system) | A senior with more eyes: pair or team review, a rollout and a rollback plan |

Set `complexity_confidence` to `high` only when the sources and the code read in phase 2 settle all three points; use `medium` or `low` when the rating rests on assumptions (the tables then show `high?`). A listed-only action shows a draft from the script (the severity of its findings, one level up for many findings, always `?`); the refinement replaces it.

## Done when

`upsert-action` exits 0 for every batch and the detailed clusters are covered.
