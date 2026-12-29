# get-azure-devops-contents scripts

TypeScript scripts behind the `get-azure-devops-contents` skill. They wrap the `az` CLI and `az rest` to read Azure DevOps work items, pull request metadata and threads, and YAML pipelines (runs, timelines, logs, approvals, Environments and their deployments). See [../SKILL.md](../SKILL.md) for usage by agents and [../references/pipelines.md](../references/pipelines.md) for the pipeline actions.

## Layout

Follows [agentme-edr-126](../../../126-pragmatic-hexagonal-architecture.md) layering:

- `src/adapters/cli/` - one entry point per command (parses `argv`, wires connectors, sets the exit code)
- `src/adapters/connectors/` - `az/` runs the az CLI, `pandoc/` converts HTML to markdown when pandoc is installed, `local-fs/` checks and removes downloaded files
- `src/app/` - command flows and pure helpers. Receive every dependency as an injected port
- `src/shared/` - constants and the `ExitError` type
- `*_mock.ts` - reusable in-memory world used by the tests

## Usage

```bash
npx -y tsx@4.23.15 src/adapters/cli/work-item-get.ts --work-item-url <url> [--download-dir <dir>] [--no-download]
npx -y tsx@4.23.15 src/adapters/cli/pr-metadata-get.ts --pr-url <url>
npx -y tsx@4.23.15 src/adapters/cli/pr-comments-list.ts --pr-url <url>
npx -y tsx@4.23.15 src/adapters/cli/pipelines-search.ts (--repo-url <url> | --project-url <url>) [--project <name>] [--name <text>] [--yaml-path <text>] [--limit <n>]
npx -y tsx@4.23.15 src/adapters/cli/pipeline-get.ts --pipeline-url <url>
npx -y tsx@4.23.15 src/adapters/cli/runs-list.ts --pipeline-url <url> [--top <1-200>] [--branch <name>] [--result <r>] [--status <s>] [--since <date>]
npx -y tsx@4.23.15 src/adapters/cli/run-get.ts --run-url <url>
npx -y tsx@4.23.15 src/adapters/cli/run-timeline.ts --run-url <url> [--stage <name>] [--format json|table]
npx -y tsx@4.23.15 src/adapters/cli/run-approvals-list.ts --run-url <url>
npx -y tsx@4.23.15 src/adapters/cli/environments-list.ts --project-url <url> [--name <text>] [--limit <n>]
npx -y tsx@4.23.15 src/adapters/cli/environment-deployments-list.ts --project-url <url> (--environment <name> | --environment-id <id>) [--top <1-200>]
npx -y tsx@4.23.15 src/adapters/cli/run-logs-get.ts --run-url <url> (--log-ids <id,id,...> | --step <name> [--stage <name>]) [--output-dir <dir>] [--grep <regex>] [--tail <n> | --max-lines <n>]
npx -y tsx@4.23.15 src/adapters/cli/repo-file-get.ts --repo-url <url> --path <repo-file-path> [--ref <branch|tag|sha>]
npx -y tsx@4.23.15 src/adapters/cli/tags-list.ts --repo-url <url> (--prefix <text> | --commit <sha>)
```

## Fair use

Every request waits on the per-host throttle from the `skill-commons` library skill (at most 2 requests per second per host, one at a time, per [agentme-edr-129](../../../129-external-request-fair-use.md)). The skill imports it only through `src/shared/skill-commons.ts` (declared in `deps-scripts` in `SKILL.md`, per [agentme-edr-005](../../../../principles/005-skill-scripts-and-composition.md) rule 02); change it only through that policy. Add `--max-rps <n>` to any command to raise the rate for one run, only when the user asked for it; an invalid value exits with code 2. `rate-limit` of the same library waits `Retry-After` (5 s when absent) and retries a rate-limited call once.

## Development

- `make lint` runs `tsc --noEmit` and ESLint with zero warnings
- `make test` runs Jest with an 80% coverage floor
- `make clean` removes `node_modules` and caches

The skill-level `Makefile` in the parent folder only delegates to these targets. The sibling library is declared in `deps-scripts` and bundled by `compile-skill-bundle`; `compile-skill-bundle check` in the root `make lint` verifies the `deps-scripts` declaration of `skill-commons`.
