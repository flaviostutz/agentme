# check-skillinspector-findings scripts

TypeScript scripts behind the `check-skillinspector-findings` skill. They start a pinned SkillSpector static scan (`uvx skillspector==2.14.0 scan <skill> --no-llm`) on a clean copy of each skill, read its JSON, apply the baseline hygiene rules of [agentme-edr-policy-022](../../../022-skill-security-and-quality-standard.md) and write `chat.md`, `report.md` and the standard `findings.json` ([agentme-edr-policy-021](../../../021-findings-and-actions-standard.md)). One runtime dependency: `yaml` (reads baseline reasons).

## Layout

Layered per [agentme-edr-126](../../../../application/126-pragmatic-hexagonal-architecture.md) and [agentme-edr-005](../../../005-skill-scripts-and-composition.md):

- `src/adapters/cli/check-skillinspector-findings.ts` - process entry point
- `src/adapters/cli/cli.ts` - flags, run folder, gates and exit codes
- `src/adapters/connectors/uvx/skillspector.ts` - the `uvx` command line and process runner
- `src/adapters/connectors/local-fs/` - skill discovery, clean copy (no symlinks, no `node_modules`, no `*.test.*` files) and file access
- `src/app/scan-result.ts`, `baseline.ts`, `scan-skill.ts` - JSON contract check, baseline hygiene, one skill scan
- `src/app/findings.ts`, `gate.ts`, `report.ts` - findings records, gate reasons, `chat.md` and `report.md`
- `src/shared/skill-commons.ts` - the single re-export of the `skill-commons` library
- `*.test.ts`, `testkit_mock.ts`, `src/app/fixtures/` - Jest tests; the fixtures are scans recorded from the real tool

## Usage

```bash
npx -y tsx@4.23.15 src/adapters/cli/check-skillinspector-findings.ts ../../some-skill
npx -y tsx@4.23.15 src/adapters/cli/check-skillinspector-findings.ts ../.. --fail-on-findings --fail-on-incomplete
npx -y tsx@4.23.15 src/adapters/cli/check-skillinspector-findings.ts ../../some-skill --osv-db osv.db --min-coverage 90
```

| Option | Meaning |
|---|---|
| `--run-name <name>` | Run folder name in `.tmp/check-skillinspector-findings/` (default: local time `YYYYMMDDHHMMSS`) |
| `--fail-on-findings` | Exit 1 when a skill has an active high or critical finding |
| `--fail-on-incomplete` | Exit 1 when the coverage of a scan is partial |
| `--min-coverage <0-100>` | Exit 1 when the coverage of a scan is below this percentage |
| `--fixes <file>` | With `--run-name`: render the earlier run again, without scanning, using the fixes in this JSON file `{"<finding key>": "<fix of up to 15 words>"}`; invalid fixes exit 2 |
| `--osv-db <path>` | Offline OSV database (sets `SKILLSPECTOR_OSV_DB_PATH`) instead of osv.dev lookups |

A skill baseline is the file `.skillspector-baseline.yaml` in the skill folder. Matching is by rule and file; every entry needs a specific reason of at least 20 characters.

Output is `chat.md` (printed unchanged), `report.md`, `findings.json` and one `<skill>.skillspector.json` per skill in the run folder.

## Exit codes

- `0` no gate failed
- `1` a gate failed, a skill scan failed or a runtime error occurred
- `2` usage error or halt (SkillSpector version or JSON contract mismatch, `uv` missing, invalid findings file)

## Development

```bash
make install
make lint
make test
```
