# resolve-pr-comments scripts

TypeScript script behind the `resolve-pr-comments` skill. `src/adapters/cli/update-section.ts` reads and updates the tracking file (`.tmp/resolve-pr-comments/<run-name>/review-pr-<N>.md`) by stable section id. See [../SKILL.md](../SKILL.md) for usage by agents.

## Layout

Layered per [agentme-edr-126](../../../../application/126-pragmatic-hexagonal-architecture.md) (the sources exceed ~400 lines):

- `src/adapters/cli/update-section.ts` - CLI entry point: argument handling, file and stdio access (injected as `Io`), exit code
- `src/app/section-file.ts` - pure parsing and editing of the tracking file lines

## Usage

```bash
npx -y tsx@4.23.15 src/adapters/cli/update-section.ts --help
npx -y tsx@4.23.15 src/adapters/cli/update-section.ts list <file> [--json]
npx -y tsx@4.23.15 src/adapters/cli/update-section.ts get <file> <id> <field> [--joined]
```

## Development

- `make lint` runs `tsc --noEmit` and ESLint with zero warnings
- `make test` runs Jest with an 80% coverage floor
- `make clean` removes `node_modules` and caches

The skill-level `Makefile` in the parent folder delegates to these targets. The skill is not bundled in place; `compile-skill-bundle` distributes it together with the dependencies declared in its `SKILL.md` (`deps-skills`, `deps-res`, `deps-bin`).
