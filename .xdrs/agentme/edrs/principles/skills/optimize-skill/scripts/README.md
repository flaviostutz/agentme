# optimize-skill scripts

TypeScript scripts behind the `optimize-skill` skill. They turn a session log into a metrics digest and check a skill folder against mechanical skill rules. See [../SKILL.md](../SKILL.md) for usage by agents.

## Layout

Follows [agentme-edr-126](../../../../application/126-pragmatic-hexagonal-architecture.md) layering:

- `src/adapters/cli/` - `analyze.ts` (digest) and `lint-skill.ts` (rules) entry points, plus `deps.ts` with the real file system
- `src/adapters/connectors/harness/` - one adapter per harness log format; `claude-code.ts` and `copilot.ts` convert Claude Code and Copilot session logs into the neutral trace
- `src/app/` - trace schema and validation, digest, skill lint and the commands, with every dependency injected
- `src/shared/` - constants and the `ExitError` type
- `*_mock.ts` - reusable in-memory world used by the tests

## Usage

```bash
npx -y tsx@4.23.15 src/adapters/cli/analyze.ts [--file <session.jsonl> | --trace <trace.json>] [--harness claude-code|copilot] [--target <skill>] [--skill-dir <dir>]
npx -y tsx@4.23.15 src/adapters/cli/lint-skill.ts --skill-dir <dir>
```

Exit codes: 0 success, 1 runtime failure or lint errors, 2 invalid input, 3 session log not found. Output is JSON on stdout.

## Neutral trace

`schemaVersion: 1` JSON with `harness`, `malformedLines`, `activations` and `turns` (one turn per model message, its `calls` are one batch). It holds names, sizes and counts only. To support another harness, add `src/adapters/connectors/harness/<name>.ts` that emits this shape, with tests.

## Development

- `make lint` runs `tsc --noEmit` and ESLint with zero warnings
- `make test` runs Jest with an 80% coverage floor
- `make clean` removes `node_modules` and caches
