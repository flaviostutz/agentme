# skill-commons scripts

Stdlib-only TypeScript shared by the skills that call external servers, per [agentme-edr-129](../../../129-external-request-fair-use.md). Dependent skills import `src/index.ts` through their own `src/shared/skill-commons.ts`, declared in `deps-scripts` by the dependent skill and bundled by `compile-skill-bundle` ([agentme-edr-005](../../../../principles/005-skill-scripts-and-composition.md) rule 02). See [../SKILL.md](../SKILL.md) for wiring a skill.

## Layout

Flat `src/` (below the layering threshold of [agentme-edr-126](../../../126-pragmatic-hexagonal-architecture.md) rule 07):

- `src/index.ts` - the only file dependents import
- `src/help.ts` - `--help` / `-h` handling that prints a command's usage and examples to stdout
- `src/throttle.ts` - per-host throttle, `--max-rps` parsing with an injected error factory
- `src/rate-limit.ts` - `Retry-After` wait and single retry

## Usage

```ts
import { createThrottle, extractMaxRps, withRateLimitRetry } from './shared/skill-commons';

const { maxRps, rest } = extractMaxRps(argv, usageError);
```

## Development

- `make lint` runs `tsc --noEmit` and ESLint with zero warnings
- `make test` runs Jest with an 80% coverage floor
- `make clean` removes `node_modules` and caches
