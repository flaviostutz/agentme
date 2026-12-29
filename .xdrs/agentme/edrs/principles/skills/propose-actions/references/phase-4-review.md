# Phase 4: Review

Goal: prove that the plan is complete and consistent before the files are built.

## Run

```
npx -y tsx@4.23.15 src/adapters/cli/check.ts --out-dir <run-dir> [--actions <file>]
```

Exit 0 prints `ok: N action(s) cover M pending finding(s), each exactly once`. Exit 2 lists the problems: a pending finding in no action (or only listed), a finding in two actions, an unknown finding, a bad `depends_on` (unknown key or cycle) or an invalid or wrong-version `actions.json`.

Findings that are not detailed are covered by placeholders at build time; to check a plan with placeholders, run `build --placeholders` first, then `check --actions <run-dir>/actions.json`.

## Review the content

For every detailed action, check against the sources read in phase 2:

1. The description has numbered steps that one team can do, and no value that no source supports.
2. `grounding.level` matches the sources named; `needs_research` actions have `kind: research`.
3. The title and the executive summary say the same thing as the steps; every step cites a source in `sources` (`upsert-action` rejects a grounded or partial action with an uncited step).
4. Sensitive findings carry no `clues` or `notes` text.
5. The effort is in days, `effort_confidence` is set, and the order of `depends_on` is possible.
5b. The complexity is evaluated again against the context map and the code read: the rating follows the worst of difficulty, impact of a mistake and chance of failure, the reasoning names what decides it, a `critical` or `high` action says the reviewers it needs, and the confidence is `high` only when nothing the rating depends on is assumed.
6. Double-check each proposal against the XDRS and the source code involved: read again the documents and the code of the component and confirm that the steps make sense in their light, that each platform fix stays within its documented `provides`, and that every action that asks another team carries the instructions of its `team_request` with their sources. List the files read in `verified_against` (1 to 10 workspace paths) and send the action again when anything changed. `check` fails when a `monitor` lacks the request of a fix team or an external review, intake or approval step has no action of its team.

Fix an action by sending it again with `upsert-action`.

## Done when

`check` exits 0 and no review item is open.
