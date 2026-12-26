# Action hints: preparing and fetching

`action-hints.json` ([agentme-edr-021](../../../021-findings-and-actions-standard.md) rule 14) holds prepared data and tips per finding. `build` and `refine` only read it. Two commands write it, so that a provider skill needs no code of its own for the file: it supplies rules, rows and one command that fetches the material of a single finding.

## prepare-hints

`prepare-hints --out-dir <run-dir> --rules <hint-rules.json> --rows <hint-rows.json> --provider-skill <name> --provider-command <template>` writes the file for the pending findings of the run. Run it after `candidates`.

- Rules (`hint-rules.json`): `{ "types": { "<finding type>": { "attachments": true, "facts": [{ "label": "Risk", "field": "risk" }], "tips": [{ "text": "...", "field": "details", "contains": "attached" }] } } }`. A fact is `label: value` of one field of the row; a tip without `field` is always shown, with `field` and `contains` only when the field has that text (case-insensitive). Text over 200 characters is cut.
- Rows (`hint-rows.json`): `{ "<producer>:<finding key>": { "attachments": true, "fields": { "risk": "high" } } }`, what the provider read about each finding. The values are plain text; a missing row means no facts.
- A finding of a type in the config `sensitive_types` gets `skipped` with no text. A finding of a type without rules, or with nothing to say, gets no hint. With `attachments` true in both the rule and the row the hint is `pending`, else `fetched`.
- A repeat keeps a `fetched` hint with what it fetched and makes `failed` and `pending` hints again.

## fetch-hints

`fetch-hints --out-dir <run-dir> --provider "<command with {key}>" [--keys <producer:key,...>]` runs the provider once for each `pending` or `failed` hint (or each of `--keys`), without a shell: the command is split into words (double quotes keep a word together) and `{key}` becomes `producer:key`. The provider prints one JSON on stdout: `{ "facts": [], "links": [], "files": [] }` (added after the facts of the rules, within the caps of rule 14) or `{ "status": "failed", "reason": "..." }`. A non-zero exit or output that is not JSON makes the hint `failed` with a reason; the run goes on and the command exits 0. The file is written after each finding, so an interrupted run resumes; `fetched` and `skipped` hints are never fetched again.

The command is given by the instructions of the provider skill; the `provider` object in the file only says which skill that is, and `refine` prints it. Then repeat `refine` and `build`.
