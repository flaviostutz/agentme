# get-openalex-contents scripts

TypeScript scripts behind the `get-openalex-contents` skill. They read scholarly works, citation links and the request budget from the OpenAlex API over https. See [../SKILL.md](../SKILL.md) for usage by agents.

## Layout

Follows [agentme-edr-126](../../../126-pragmatic-hexagonal-architecture.md) layering:

- `src/adapters/cli/` - one entry point per command (parses `argv`, wires connectors, sets the exit code)
- `src/adapters/connectors/` - `http/` calls the API, `keychain/` reads the optional API key through `cross-keychain`
- `src/app/` - command flows, URL building, budget parsing, abstract rebuild and query privacy checks
- `src/shared/` - the `ExitError` type
- `*_mock.ts` - reusable in-memory world used by the tests

## Usage

```bash
npx -y tsx@4.23.15 src/adapters/cli/works-list.ts --search "<text>" [--filter <f>] [--sort <s>] [--per-page <n>] [--cursor <c> | --page <n>] [--select <fields>]
npx -y tsx@4.23.15 src/adapters/cli/work-get.ts (--id <W123> | --doi <10.x/y>) [--select <fields>]
npx -y tsx@4.23.15 src/adapters/cli/budget-get.ts
```

Environment: `OPENALEX_NO_KEY=1` forces keyless mode, `OPENALEX_KEYCHAIN_BIN` replaces the keychain CLI and `OPENALEX_BASE_URL` points to a local test server.

## Development

- `make lint` runs `tsc --noEmit` and ESLint with zero warnings
- `make test` runs Jest with an 80% coverage floor
- `make clean` removes `node_modules` and caches
