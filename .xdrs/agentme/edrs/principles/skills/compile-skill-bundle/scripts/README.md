# compile-skill-bundle scripts

TypeScript scripts behind the `compile-skill-bundle` skill. They compile a skill into a flat, zippable bundle and verify it against its sources. See [../SKILL.md](../SKILL.md) for usage by agents and [agentme-edr-006](../../../006-flat-skill-bundling.md) for the rules.

## Layout

Follows [agentme-edr-126](../../../../application/126-pragmatic-hexagonal-architecture.md) layering:

- `src/adapters/cli/` - the entry point `compile-skill-bundle.ts` and `deps.ts` (argument handling, exit codes, real dependencies)
- `src/adapters/connectors/` - `fs.ts` (file system) and `run.ts` (child processes: `git`, `npm`, `zip`, `unzip`, `tsx`, `python3`, `uvx`)
- `src/app/` - the planner (`plan*.ts`, `manifests.ts`, `preflight.ts`), `compile.ts`, `verify.ts`, `status.ts`, `check.ts`, `suggest-metadata.ts`, `bundling.ts`, report rendering (`report.ts`, `reports.ts`) and the command dispatcher `commands.ts`. Every dependency is an injected port (`ports.ts`)
- `src/shared/` - constants, hashing and the `ExitError` type
- `*_mock.ts` - the temp git repository kit used by the tests

## Usage

```bash
npx -y tsx@4.23.15 src/adapters/cli/compile-skill-bundle.ts plan <skill-dir>
npx -y tsx@4.23.15 src/adapters/cli/compile-skill-bundle.ts compile <skill-dir>
npx -y tsx@4.23.15 src/adapters/cli/compile-skill-bundle.ts verify <skill-dir> [--skip-install]
npx -y tsx@4.23.15 src/adapters/cli/compile-skill-bundle.ts status <skill-dir>
npx -y tsx@4.23.15 src/adapters/cli/compile-skill-bundle.ts check [repo-dir]
npx -y tsx@4.23.15 src/adapters/cli/compile-skill-bundle.ts suggest-metadata [repo-dir]
```

Every command writes `chat.md`, `report.md` and `report.json` under `.tmp/compile-skill-bundle/<skill>/` (or `.../check`, `.../suggest-metadata`) and prints `chat.md` followed by a `results-path:` line. Exit codes: 0 success, 1 blockers, failed checks or findings, 2 invalid usage. The compile runs `npm install --package-lock-only` and `zip`; verify unzips a copy, runs `npm ci` and the entry points.

The compile never bundles code on its own: it reads the `deps-skills`, `deps-scripts`, `deps-res` and `deps-bin` declarations of the skill, copies the files they reach with new names and rewrites only static import specifiers, exact-match path literals and `SKILL.md` references, each recorded as an edit in `bundling.json` so verify can revert them and diff against the source. Bundles of an older `bundling.json` schema are rejected and must be compiled again from scratch.

## Development

- `make lint` runs `tsc --noEmit` and ESLint with zero warnings
- `make test` runs Jest with an 80% coverage floor; tests use temporary git repositories and fake `npm`, `tsx` and `uvx`, and need `git`, `python3` 3.11+ and `zip`
- `make clean` removes `node_modules` and caches

The skill-level `Makefile` in the parent folder delegates to these targets and runs a smoke command. The library `typescript` is a runtime dependency of the scripts (TypeScript compiler API for scanning imports).
