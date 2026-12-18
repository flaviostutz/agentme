---
name: skill-commons
description: >
  Library skill with the shared, stdlib-only scripts of other skills: the per-host request
  throttle (2 requests per second, --max-rps) and the rate-limit retry of agentme-edr-129. Not run
  on its own. Activate when writing or reviewing a skill script that calls an external server, or
  when wiring a skill to import another skill's scripts through SCRIPT_DEPS.
metadata:
  author: flaviostutz
  version: "1.0.0"
  updated: 2026-12-18
---

## Overview

Owns the code that several skills would otherwise copy, per [agentme-edr-005](../../../principles/005-skill-scripts-and-composition.md) rule 02. Skills with scripts import it through `scripts/src/index.ts` and declare it in `SCRIPT_DEPS`. It is a library, not a workflow: no command of this skill is run by an agent.

### Inputs

#### Required
- A skill script that needs the throttle or the rate-limit retry

#### Optional
- A user-approved `--max-rps <n>` for the current task

### Outputs

#### Contents
- None

#### Changes
- A re-export file and a `SCRIPT_DEPS` entry in the dependent skill

### Halt Conditions
- The dependent skill is bundling-enabled, which `SCRIPT_DEPS` does not allow
- The shared code would need a runtime dependency or another skill's scripts
- The dependent skill would import an internal file instead of `index.ts`

### Runtime Requirements
- Node.js 22+ with `npx`, as every skill script (`npx -y tsx@4.23.15`)
- This folder sits beside the dependent skill, in the same package

## Instructions

Follow these steps to give a skill script the shared throttle ([agentme-edr-129](../../129-external-request-fair-use.md) rule 06).

1. Add `SCRIPT_DEPS := ../skill-commons` to the skill `Makefile` and run `check-script-deps` from its `lint` and `test` targets, as in the example below.
2. Create `scripts/src/shared/skill-commons.ts` with the single line `export * from '../../../../skill-commons/scripts/src/index';`. Adjust the number of `../` for the skill folder depth. Only this file imports the library.
3. Import `createThrottle`, `extractMaxRps`, `withRateLimitRetry` and the other exports from `./shared/skill-commons` in the connector and the CLI wiring.
4. Pass the skill's own error factory, for example `extractMaxRps(argv, usageError)`, so the skill keeps its exit codes.
5. Remove `rootDir` from `scripts/tsconfig.json`, which would reject files outside `src`, and make sure the skill is not bundled: its `build` target only cleans and prints `not bundled`.
6. Run `make lint test` in the skill. Expect the guard and the type check to pass.

The `Makefile` fragment:

```makefile
SCRIPT_DEPS := ../skill-commons

lint test: check-script-deps

check-script-deps:
	@for d in $(SCRIPT_DEPS); do \
		n=$$(basename $$d); \
		[ -f $$d/scripts/src/index.ts ] || { echo "missing script dependency $$d"; exit 1; }; \
		[ ! -f $$d/Makefile ] || ! grep -q '^SCRIPT_DEPS *:= *[^ ]' $$d/Makefile || { echo "$$d must not declare SCRIPT_DEPS"; exit 1; }; \
		grep -q "$$n/scripts/src/index'" scripts/src/shared/$$n.ts || { echo "scripts/src/shared/$$n.ts must import $$n/scripts/src/index"; exit 1; }; \
		if grep -rl "$$n/scripts" scripts/src --include='*.ts' | grep -v "scripts/src/shared/$$n.ts"; then \
			echo "only scripts/src/shared/$$n.ts may import $$n"; exit 1; \
		fi; \
	done
```

Changes to the exports of `scripts/src/index.ts` update every dependent skill in the same change, because they are released together.

## Examples

- "Add the fair-use throttle to the new Jira skill." The agent adds `SCRIPT_DEPS`, the re-export file and the `extractMaxRps(argv, usageError)` call, then runs `make lint test`.
- "Why does get-github-contents fail with `missing script dependency ../skill-commons`?" The skill folder was copied without its sibling; restore the full package.

## Edge Cases

- A skill outside this folder uses a longer relative path in its re-export file; the guard still checks the file name `shared/skill-commons.ts`.
- A skill without external requests needs no `SCRIPT_DEPS`.

## Anti-Patterns

- **Mistake:** Copying `throttle.ts` into a new skill.
  **Why it happens:** The older skills still showed copies as the pattern.
  **Instead:** Declare `SCRIPT_DEPS` and re-export from `skill-commons`.
- **Mistake:** Importing `skill-commons/scripts/src/throttle` from a connector.
  **Why it happens:** The deep path is shorter than going through the re-export file.
  **Instead:** Import from `./shared/skill-commons` only; the guard rejects deep imports.
- **Mistake:** Making the `build` target of a skill with `SCRIPT_DEPS` produce a bundle.
  **Why it happens:** Other skills in the folder are bundled.
  **Instead:** Keep `build` a no-op that prints `not bundled`; such skills ship with the full package.
- **Mistake:** Adding an npm package or a call into another skill to this library.
  **Why it happens:** A helper looks too useful to rewrite.
  **Instead:** Keep it stdlib-only so dependents never install its dependencies.
