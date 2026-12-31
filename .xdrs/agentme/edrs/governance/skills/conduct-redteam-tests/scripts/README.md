# conduct-redteam-tests scripts

TypeScript scripts behind the [conduct-redteam-tests](../SKILL.md) skill. They check that the target is safe, score and select scenarios, and render the report files of a run. They attack nothing: the attack scripts are written per session. Zero runtime dependencies: Node.js built-ins and `skill-commons`.

## Commands

- `redteam.ts rank --run-dir <dir> [--round <n>] [--select S01,S02]` - validate `scenarios.json`, write `selection.json` and `ranking.md`
- `redteam.ts report --run-dir <dir> [--root <repo>]` - read `results/`, write `report.json`, `report.md`, `chat.md`, `findings.json`, `propose-config.json`

Exit codes: 0 ok, 1 runtime failure, 2 invalid input or unsafe target.

## Layout

- `src/adapters/cli/` - entry point, options, files and exit codes
- `src/app/scenarios.ts` - validation, target safety, scoring, selection
- `src/app/report.ts` - status of each scenario and the C-I-A verdicts
- `src/app/render.ts` - Markdown and standard findings

## Develop

`make lint test`
