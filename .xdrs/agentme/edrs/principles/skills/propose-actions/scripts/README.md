# propose-actions scripts

TypeScript scripts behind the `propose-actions` skill. They validate findings files, check and store the actions written by the agent, and build `actions.json`, `chat.md` and `actions.md`. See [../SKILL.md](../SKILL.md) for usage by agents.

## Layout

Follows [agentme-edr-126](../../../../application/126-pragmatic-hexagonal-architecture.md) layering:

- `src/adapters/cli/` - one entry point per command (parses `argv`, wires the store, sets the exit code)
- `src/adapters/connectors/local-fs/` - the file system store
- `src/app/` - command flows, the planning rules (`plan*.ts`, `standard-*.ts`) and the renderers (`render-*.ts`: table, report, chat); every dependency is an injected port
- `src/shared/` - constants, types, `ExitError` and `skill-commons.ts`, the only file that imports the `skill-commons` library declared in `deps-scripts`
- `src/world_mock.ts` - the in-memory world used by the tests
- `fixtures/` - findings files of two producers, one with a newer schema version, an actions batch and the golden `chat.md` and `actions.md`

## Usage

Every command takes `--out-dir <run-dir>` except `candidates`, which creates the run folder `.tmp/propose-actions/<run-name>/`.

```bash
npx -y tsx@4.23.15 src/adapters/cli/candidates.ts --findings <findings.json|folder> [--findings ...] [--config <file>] [--run-name <name>] [--today YYYY-MM-DD] [--detail <n>] [--assume <producer>[:severity=..,status=..,target_date=<date|none>]] [--assume-defaults]
npx -y tsx@4.23.15 src/adapters/cli/match.ts --out-dir <run-dir> [--previous <actions.json|run-dir>] [--new <producer:key,...>] [--redo <action-key,...>]
npx -y tsx@4.23.15 src/adapters/cli/upsert-action.ts --out-dir <run-dir> --file <action(s).json>
npx -y tsx@4.23.15 src/adapters/cli/check.ts --out-dir <run-dir> [--actions <actions.json>]
npx -y tsx@4.23.15 src/adapters/cli/build.ts --out-dir <run-dir> [--previous <actions.json|run-dir>] [--placeholders] [--max-rows <n>] [--mode full|delta] [--group <name,...>]
npx -y tsx@4.23.15 src/adapters/cli/refine.ts --out-dir <run-dir> (--rows <n,n> | --keys <key,key> | --next <n>)
```

Exit codes: 0 ok, 1 runtime failure, 2 invalid input or halt (wrong `schema_version`, two files of one producer, unknown config key, rejected action, coverage failure), 3 a question for the user (missing severity, status or target date).

Files in the run folder: `.work/candidates.json`, `.work/config.json`, `.work/analysis.json`, `.work/match.json` (written by `match`), `.work/refine/`, `actions.json`, `chat.md`, `actions.md`, and the optional `action-hints.json` (written by `prepare-hints` or by a producer or hints provider, filled by `fetch-hints`, read by `build` and `refine`).

## Development

- `make lint` runs `tsc --noEmit` and ESLint with zero warnings
- `make test` runs Jest with an 80% coverage floor, including an end-to-end dry run on the fixtures (`candidates`, `upsert-action`, `check`, `build`); `match.test.ts` covers the reuse of a previous plan that golden-checks `chat.md` and `actions.md`
- `build` of the skill is a no-op: `compile-skill-bundle` distributes the skill and the library
