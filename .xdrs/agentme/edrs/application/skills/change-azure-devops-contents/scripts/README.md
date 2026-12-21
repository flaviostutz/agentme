# change-azure-devops-contents scripts

TypeScript scripts behind the `change-azure-devops-contents` skill. They wrap `az rest` to write pull request threads and to comment on, update and create work items, each idempotent and verified by read-back. See [../SKILL.md](../SKILL.md) for usage by agents.

## Layout

Follows [agentme-edr-126](../../../126-pragmatic-hexagonal-architecture.md) layering:

- `src/adapters/cli/` - one entry point per command (reads the items file, sets the exit code)
- `src/adapters/connectors/` - `az` CLI, items-file, temp body file and `pandoc` connectors
- `src/app/` - handlers and pure helpers. Receive every dependency as an injected port
- `src/shared/` - the `ExitError` type
- `*_mock.ts` - reusable in-memory fake `az` used by the tests

## Usage

Every command reads a JSON array of items from `--input <file>` or stdin and prints one result per item.

```bash
npx -y tsx@4.23.15 src/adapters/cli/pr-comment-create.ts --input items.json   # [{prUrl, body}]
npx -y tsx@4.23.15 src/adapters/cli/pr-comment-reply.ts --input items.json   # [{prUrl, commentId, body}]
npx -y tsx@4.23.15 src/adapters/cli/pr-thread-status-set.ts --input items.json   # [{prUrl, commentId, status}]
npx -y tsx@4.23.15 src/adapters/cli/work-item-comment-create.ts --input items.json   # [{workItemUrl, body}]
npx -y tsx@4.23.15 src/adapters/cli/work-item-update.ts --input items.json   # [{workItemUrl, expectedRev, title?, body?, bodyField?}]
npx -y tsx@4.23.15 src/adapters/cli/work-item-create.ts --input items.json   # [{workItemUrl, type, title, body, areaPath?, iterationPath?}]
```

## Fair use

Every request waits on the per-host throttle from the `skill-commons` library skill (at most 2 requests per second per host, one at a time, per [agentme-edr-129](../../../129-external-request-fair-use.md)). The skill imports it only through `src/shared/skill-commons.ts` (declared in `deps-scripts` in `SKILL.md`, per [agentme-edr-005](../../../../principles/005-skill-scripts-and-composition.md) rule 02); change it only through that policy. Add `--max-rps <n>` to any command to raise the rate for one run, only when the user asked for it; an invalid value exits with code 2. `rate-limit` of the same library waits `Retry-After` (5 s when absent) and retries a rate-limited call once.

## Development

- `make lint` runs `tsc --noEmit` and ESLint with zero warnings
- `make test` runs Jest with an 80% coverage floor
- `make clean` removes `node_modules` and caches

The skill-level `Makefile` in the parent folder only delegates to these targets. The sibling library is declared in `deps-scripts` and bundled by `compile-skill-bundle`; `compile-skill-bundle check` in the root `make lint` verifies the `deps-scripts` declaration of `skill-commons`.
