# Phase 1: Candidates

Goal: read and validate the findings files, merge them and rank the clusters, with the user answering at most one question per producer.

## Run

```
npx -y tsx@4.23.15 src/adapters/cli/candidates.ts --findings <findings.json|run-folder> [--findings ...] \
  [--config <file>] [--run-name <name>] [--today YYYY-MM-DD] [--detail <n>] \
  [--assume <producer>[:severity=<v>,status=<v>,target_date=<YYYY-MM-DD|none>]] [--assume-defaults]
```

- `--findings` is repeatable; a folder means its `findings.json`. At least one is required.
- `--detail <n>` overrides `detail_top`, the number of top clusters suggested for detail.
- `--today` fixes the date used for the urgency (tests and reproducible runs).

## Halt rules (exit 2)

- A file with a `schema_version` other than 1, or without one: halt, name the skill that must be upgraded or the file to fix. Never read it partially.
- Two files of the same producer: halt and ask the user which one to use; do not merge them.
- An invalid file, an unknown config key or a wrong config type.

## Missing values (exit 3)

Only findings with status `open` or `in_progress` are planned; `resolved` and `closed` ones are listed as "no longer pending".

When findings lack severity, status or target date, the command prints `NEEDS ANSWER` on stderr with the questions per producer and the proposed defaults (severity `medium`, status `open`, target date `none`), writes nothing and exits 3.

1. Ask the user once per producer, in one message (<100 words, one question per producer, the defaults proposed as the recommended answer, per [agentme-edr-003](../../../003-hitl-question-content.md)).
2. Run the command again with `--assume <producer>:severity=...,status=...,target_date=...` for each producer; a bare `--assume <producer>` or `--assume-defaults` accepts the defaults.
3. The values filled this way are marked `assumed` on the finding and listed as a warning in the plan.

## Output

The command prints `config:` (the file, or `none, generic defaults apply`), `run-dir:` (use it as `--out-dir` afterwards), one line per file, `pending: N; no longer pending: M`, the clusters ranked by urgency and size, the `warning:` lines and `previous-candidate:`.

Files in the run folder: `.work/candidates.json` (pending findings, clusters, warnings) and `.work/config.json` (the resolved config).

Urgency comes from the severity and the target date of each finding, with `days = target date - today`. Per severity the rule has `now_days`, `then_days` and `no_date`: `days <= now_days` is `now`, `days <= then_days` is `then`, otherwise `later`; without a date the result is `no_date`. Defaults (`then_days` is `urgency_days`, 21):

| Severity | `now_days` | `no_date` |
| --- | --- | --- |
| critical, high | 14 | `now` |
| medium, low, info | 0 | `later` |

`info` counts as `low` when comparing severities. A cluster and an action take the most urgent urgency and the highest severity of their findings, and are ranked by urgency, severity, size and earliest date. The `urgency_rules` config key overrides the rules per severity.

## Previous plan

`previous-candidate:` names the newest earlier `actions.json` found under `.tmp/propose-actions/`, or `none found`. Use it only after the user confirms it, by passing it as `--previous` to `build`.

## Done when

The command exits 0, `.work/candidates.json` exists and every producer asked about has an answer.
