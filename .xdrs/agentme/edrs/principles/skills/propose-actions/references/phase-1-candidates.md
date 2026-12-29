# Phase 1: Candidates

Goal: read and validate the findings files, merge them and rank the clusters, with the user answering at most one question per producer.

## Run

```
npx -y tsx@4.23.15 src/adapters/cli/candidates.ts --findings <findings.json|run-folder> [--findings ...] \
  [--config <file>] [--run-name <name>] [--today YYYY-MM-DD] [--detail <n>] \
  [--assume <producer>[:severity=<v>,status=<v>,target_date=<YYYY-MM-DD|none>]] [--assume-defaults]
```

- `--findings` is repeatable; a folder means its `findings.json`. At least one is required.
- `--detail <n>` overrides `detail_top` (default 1), the number of clusters suggested for detail.
- `--today` fixes the date used for the urgency (tests and reproducible runs).

## Halt rules (exit 2)

- A file with a `schema_version` other than 1, or without one: halt, name the skill that must be upgraded or the file to fix. Never read it partially.
- Two files of the same producer: halt and ask the user which one to use; do not merge them.
- An invalid file, an unknown config key or a wrong config type.

## Missing values (exit 3)

Only findings with status `open` or `in_progress` are planned; `resolved` and `closed` ones are listed as "no longer pending".

When findings lack severity, status or target date, the command prints `NEEDS ANSWER` on stderr with the questions per producer and the proposed defaults (severity `medium`, status `open`, target date `none`), writes nothing and exits 3.

1. Do not ask the user: the defaults are the standing answer.
2. Run the command again with `--assume-defaults`. Use `--assume <producer>:severity=...,status=...,target_date=...` only when the user already gave other values for a producer.
3. The values filled this way are marked `assumed` on the finding and listed as a warning in the plan.

## Output

The command prints `config:` (the file, or `none, generic defaults apply`), `run-dir:` (use it as `--out-dir` afterwards), one line per file, `pending: N; no longer pending: M`, the clusters ranked by urgency and size, the `warning:` lines and `previous-candidate:`.

Files in the run folder: `.work/candidates.json` (pending findings, clusters, warnings) and `.work/config.json` (the resolved config).

Urgency comes from the severity and the target date of each finding, with `days = target date - today`. Per severity the rule has `now_days`, `then_days` and `no_date`: `days <= now_days` is `now`, `days <= then_days` is `then`, otherwise `later`; without a date the result is `no_date`. Defaults (`urgency_days`, when set, replaces `then_days` of every severity and caps `now_days` at it):

| Severity | `now_days` | `then_days` | `no_date` |
| --- | --- | --- | --- |
| critical, high | 28 | 42 | `now` |
| medium | 21 | 35 | `later` |
| low, info | 7 | 21 | `later` |

`info` counts as `low` when comparing severities. A cluster and an action take the most urgent urgency and the highest severity of their findings, and are ranked by urgency, severity, size and earliest date. The `urgency_rules` config key overrides the rules per severity.

## Previous plan

`previous-candidate:` names the newest earlier `actions.json` found under `.tmp/propose-actions/`, or `none found`. Use it only after the user confirms it: pass it as `--previous` to `match` (to reuse its actions, [phase-1b-match.md](phase-1b-match.md)) and to `build`.

## Done when

The command exits 0, `.work/candidates.json` exists and every producer has its values (read or assumed).
