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
3. The title and the executive summary say the same thing as the steps.
4. Sensitive findings carry no `clues` or `notes` text.
5. The effort is in days, `effort_confidence` is set, and the order of `depends_on` is possible.

Fix an action by sending it again with `upsert-action`.

## Done when

`check` exits 0 and no review item is open.
