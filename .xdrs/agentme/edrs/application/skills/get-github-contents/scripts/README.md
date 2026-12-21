# get-github-contents scripts

TypeScript scripts behind the `get-github-contents` skill. They wrap the `gh` CLI to read GitHub issues, pull request metadata and pull request comments. See [../SKILL.md](../SKILL.md) for usage by agents.

## Layout

Follows [agentme-edr-126](../../../126-pragmatic-hexagonal-architecture.md) layering:

- `src/adapters/cli/` - one entry point per command (parses `argv`, wires connectors, sets the exit code)
- `src/adapters/connectors/` - `gh/` runs the gh CLI, `http/` downloads attachments without following redirects off GitHub hosts, `local-fs/` writes files
- `src/app/` - command flows and pure helpers. Receive every dependency as an injected port
- `src/shared/` - constants and the `ExitError` type
- `*_mock.ts` - reusable in-memory world used by the tests

## Usage

```bash
npx -y tsx@4.23.15 src/adapters/cli/issue-get.ts --issue-url <url> [--download-dir <dir>] [--no-download]
npx -y tsx@4.23.15 src/adapters/cli/pr-metadata-get.ts --pr-url <url>
npx -y tsx@4.23.15 src/adapters/cli/pr-comments-list.ts --pr-url <url>
```

## Fair use

Every request waits on the per-host throttle from the `skill-commons` library skill (at most 2 requests per second per host, one at a time, per [agentme-edr-129](../../../129-external-request-fair-use.md)). The skill imports it only through `src/shared/skill-commons.ts` (declared in `deps-scripts` in `SKILL.md`, per [agentme-edr-005](../../../../principles/005-skill-scripts-and-composition.md) rule 02); change it only through that policy. Add `--max-rps <n>` to any command to raise the rate for one run, only when the user asked for it; an invalid value exits with code 2. `rate-limit` of the same library waits `Retry-After` (5 s when absent) and retries a rate-limited call once.

## Development

- `make lint` runs `tsc --noEmit` and ESLint with zero warnings
- `make test` runs Jest with an 80% coverage floor
- `make clean` removes `node_modules` and caches

The skill-level `Makefile` in the parent folder only delegates to these targets. The sibling library is declared in `deps-scripts` and bundled by `compile-skill-bundle`; `compile-skill-bundle check` in the root `make lint` verifies the `deps-scripts` declaration of `skill-commons`.
