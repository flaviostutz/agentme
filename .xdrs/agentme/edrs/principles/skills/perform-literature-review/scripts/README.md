# perform-literature-review scripts

TypeScript scripts behind the `perform-literature-review` skill. They do every calculation and bulk-data step of a review: merging and deduplicating candidates, the snowball keyword prefilter, PRISMA counts, source scores, consensus labels, the APA 7 reference list, the word-count and IMRAD ratio check, full-text conversion, the review graph and child-review imports. See [../SKILL.md](../SKILL.md) for usage by agents and [../references/scoring.md](../references/scoring.md) and [../references/consensus.md](../references/consensus.md) for the formulas.

## Layout

Follows [agentme-edr-126](../../../../application/126-pragmatic-hexagonal-architecture.md) layering:

- `src/adapters/cli/` - one entry point per command (parses `argv`, wires connectors, sets the exit code)
- `src/adapters/connectors/` - `local-fs/` files, `http/` https downloads with a size limit, `process/` runs programs with argument arrays
- `src/app/` - command flows and pure helpers; `validate.ts` checks the judgement files the LLM writes
- `src/shared/` - the `ExitError` type
- `*_mock.ts` - reusable in-memory world used by the tests

## Usage

Every command runs with `npx -y tsx@4.23.15 src/adapters/cli/<command>.ts`:

| Command | Purpose |
|---|---|
| `candidates-merge --run <dir> --input <json> --origin seed\|search\|backward\|forward\|grey [--detail <t>] [--round <n>]` | Normalize and dedupe works into `data/candidates.json` |
| `snowball-prefilter --run <dir> --input <json> --keywords "<k1>,<k2>" --out <json> [--max <n>]` | Keep new works matching the keywords, best first |
| `prisma-count --run <dir>` | PRISMA-style counts to `data/prisma.json` |
| `score --run <dir> [--now-year <y>] [--top <n>]` | Source scores to `data/scores.json` |
| `consensus --run <dir> [--now-year <y>]` | Concept labels to `data/consensus.json` |
| `references-format --run <dir> [--json]` | APA 7 reference list of included sources |
| `review-ratio-check --file <review.md> --preset quick\|standard\|deep` | Word cap and IMRAD ratio (exit 3 when revision is needed) |
| `fulltext-convert (--url <https> \| --file <path>) --out <file.md>` | Download and convert to Markdown with markitdown (exit 4 when uvx is missing) |
| `graph --root-dir <dir> --action init\|add-child\|link\|set-status\|next\|show\|raise-limits` | Review graph in `graph.json` |
| `child-import --run <parent-dir> --child <child-dir>` | Merge a finished child's included sources into its parent |

Exit codes: 0 success, 1 runtime failure, 2 invalid input, 3 limit reached or revision needed, 4 missing uvx.

## Development

- `make lint` runs `tsc --noEmit` and ESLint with zero warnings
- `make test` runs Jest with an 80% coverage floor
- `make clean` removes `node_modules` and caches
