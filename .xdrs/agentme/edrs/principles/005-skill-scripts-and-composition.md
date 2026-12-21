---
name: agentme-edr-policy-005-skill-scripts-and-composition
description: Defines when a skill step must be a script instead of LLM work (calculations, bulk data, financial operations), how skill scripts are written, checked and optionally bundled (TypeScript or Python only, uniform tooling, native-first dependencies, layering by size, Makefiles, root cascade), how one skill may use another (prose activation, or a script import of a stdlib-only library skill declared in the frontmatter key script-deps and imported through its index.ts, which excludes `_core-021` bundling but not flat bundling of agentme-edr-006) and when templates move out of SKILL.md (skill over 2600 words and block over 400 words). Use when writing or reviewing a skill that has scripts, steps that compute or generate data, or dependencies on another skill.
apply-to: All skills in the agentme scope and in any scope that directly or transitively follows or extends agentme
valid-from: 2026-10-04
---

# agentme-edr-policy-005: Skill scripts and composition

## Context and Problem Statement

LLM steps that compute, validate or generate data are slow, costly and unreliable, skill scripts often skip the repository's coding, linting and test practices, and skills that call each other's scripts break when renamed or bundled alone. Copying helpers into every skill avoids that, but leaves dozens of identical files to keep in sync. Which skill steps must be scripts, how are scripts built and checked, and how may one skill use another?

## Decision Outcome

**Give the LLM judgement and orchestration and scripts every well-defined task, build scripts as ordinary modules with native-first dependencies, and compose skills through prose activation or, for shared stdlib-only code, a declared script import of a library skill**

Skill scripts follow the same coding, layering and Makefile policies as any other software. A skill uses another skill by activating it in a prose step, and shares script code only by importing the `index.ts` of a library skill it declares in `metadata.script-deps`.

### Details

#### 01-activate-other-skills-in-prose

A skill that depends on another skill MUST activate it with an explicit prose step naming the skill and the goal, for example "Step 4: Run skill `get-github-contents` to list the PR comments." The step MAY pass inputs (URLs, JSON items, file paths) and MUST state which outputs it expects back. The activated skill's own confirmations, halt conditions and known issues apply unchanged.

A skill MUST list every skill it activates in `metadata.skill-deps` per [agentme-edr-006](006-flat-skill-bundling.md) rule 02, and a bundling-enabled skill derives its `DEPS` from that key per [_core-adr-policy-021](../../../_core/adrs/principles/021-skill-bundling.md).

#### 02-shared-scripts-through-a-library-skill

A skill's scripts MUST NOT execute, `require`/`import`, or read another skill's scripts or files, except through the exception of this rule and the one for skill-processing tools: a script whose input is a skill folder (for example compile, check or review tools) MAY read any skill folder as data, and MUST NOT execute or import it. Code needed by two or more skills SHOULD live in a library skill and be imported, not copied. A skill (the dependent) MAY import the exports of another skill (the library) when all of the following hold:

- the dependent declares the library's index in `metadata.script-deps` of its `SKILL.md` (a relative path to the library's `scripts/src/index.ts`, for example `"../skill-commons/scripts/src/index.ts"`); its Makefile derives `SCRIPT_DEPS` from that key per [agentme-edr-006](006-flat-skill-bundling.md) rule 04;
- the dependent's scripts and the library are TypeScript, and the library's code is standard library only: it has no `dependencies` in its `scripts/package.json`;
- the dependent imports the library only in one file, `scripts/src/shared/<library-name>.ts`, whose only content is a re-export of the library's `scripts/src/index.ts`; every other file imports from that file, never from the library's internal files;
- the library declares no `script-deps` of its own (depth one, so no cycles);
- the dependent's `scripts/tsconfig.json` does not set `rootDir`, which would reject files outside `src`;
- the dependent is not bundling-enabled per `_core-adr-policy-021` (rule 08), and neither is any skill that lists the dependent in `DEPS`, because that bundle cannot reproduce the sibling import path without rewriting source (`_core-adr-policy-021` rule 12); flat bundling per [agentme-edr-006](006-flat-skill-bundling.md) rewrites the import and supports it;
- changes to the library's exports update every dependent in the same change, because they are released together.

A library skill is a normal skill (`SKILL.md`, `SKILL.test.md`, scripts with the tooling of rule 06) whose `SKILL.md` explains how to wire a dependent. Helpers that do not fit these conditions, for example code with runtime dependencies, MUST be copied into each skill's own `scripts/` folder containing only what that skill uses.

This rule is intentionally different in intent from `_core-adr-policy-003` ("a script needed by two skills is copied into each skill"), which targets the shared `skills/.assets/` folder and bundled skills, and from `_core-adr-policy-021` rule 14 for bundling-enabled skills; it applies only to skills that opt out of bundling.

#### 03-script-dependency-guard

Every dependent MUST define a `check-script-deps` target in its skill Makefile that loops over the `SCRIPT_DEPS` derived from `metadata.script-deps` (each entry is an index file path) and run it from `lint` and `test`. The target MUST fail when an entry's file is missing, when the library declares `script-deps` of its own, when `scripts/src/shared/<library-name>.ts` does not import `<library-name>/scripts/src/index`, and when any other file under `scripts/src` mentions the library's path. The guard in the `skill-commons` skill is the reference. The skill `skill-commons` holds the shared throttle and rate-limit code of [agentme-edr-129](../application/129-external-request-fair-use.md); a shared script library other than a skill, such as `skills/.assets/`, MUST NOT be used.

#### 04-native-first-ladder

Skill scripts, and every library or tool they need, MUST take the first rung of this ladder that works:

1. Language and standard library on the runtimes already provided by mise, with `tsx` or `uv` as the runner.
2. A tool fetched on demand with a pinned version (`npx -y <pkg>@<version>`, `uvx <pkg>==<version>`).
3. A library installed into `scripts/` (JS: `pnpm install --prod --frozen-lockfile --ignore-scripts`), only when rungs 1 and 2 cannot do the job. `SKILL.md` MUST then start with a preflight step that checks whether the dependency is present, asks the user once before installing it, and otherwise halts printing the install command.

The same native-first order MUST guide implementation choices, for example the exact-arithmetic ladder of [agentme-edr-105 rule `04`](../application/105-monetary-calculation-precision.md). A missing toolchain manager or CLI (`uv`, `gh`, `az`) MAY be installed environment-wide only after the user is told the exact command and agrees once; otherwise the skill halts printing it. Any other environment-wide install MUST NOT be requested.

#### 05-script-languages

Skill scripts MUST be written in TypeScript (run with `tsx`) or Python (run with `uv`). TypeScript is the default; Python MAY be chosen when the skill's domain needs Python libraries. CommonJS or plain JavaScript source (`.js`, `.cjs`, `.mjs`), Bash and other languages MUST NOT be used for scripts. Tool configuration files that the tooling requires (`eslint.config.mjs`, `jest.config.js`) are not scripts. A flow that is a single CLI call with no output parsing MAY stay a code block in `SKILL.md` per [agentme-edr-127](../application/127-external-system-adapter-skills.md).

#### 06-uniform-script-tooling

Every skill with scripts MUST use `scripts/` as a module root with the same tooling regardless of size, following [agentme-edr-101](../application/101-javascript-project-tooling.md) (TypeScript) or [agentme-edr-103](../application/103-python-project-tooling.md) (Python), except build emit and package publishing steps:

- **TypeScript:** `scripts/package.json` (no `"type": "module"`, `"scripts"` empty) with `pnpm-lock.yaml`, `tsx`, `typescript`, ESLint and Jest as pinned dependencies, plus `tsconfig.json` (without `rootDir` in a skill that has `script-deps`), an ESLint flat config and `jest.config.js`. Node and pnpm versions come from `.mise.toml`, never from the skill.
- **Python:** `scripts/pyproject.toml` with `uv.lock`, Ruff, ty and pytest, and Python and `uv` versions from `.mise.toml`.
- Unit tests with at least 80% coverage (lines and branches), linter and type check run with `--max-warnings 0`.
- `scripts/Makefile` with `install`, `lint`, `lint-fix`, `test` and `clean` targets running every tool through `mise exec --` per [agentme-edr-304](../platform/304-tool-execution-and-scripting.md), and `scripts/README.md` per [agentme-edr-016](016-cross-language-module-structure.md).
- Entry points run without a build step: `npx -y tsx@<version> <skill-dir>/scripts/src/.../<name>.ts` or `uvx --from <skill-dir>/scripts <command>`. The `tsx` version MUST be pinned exactly once in `scripts/package.json` and every `SKILL.md`, `README.md` and test command MUST use that same version.

Coding practices of [agentme-edr-121](../application/121-coding-best-practices.md) to [agentme-edr-125](../application/125-coding-abstraction-practices.md) apply to all scripts. A script that is rewritten for rule 05 MUST keep its behaviour and test coverage. The skill `get-github-contents` is the reference layout.

#### 07-script-layering-by-size

Source MUST live under `scripts/src/`. Scripts below the size threshold of [agentme-edr-126](../application/126-pragmatic-hexagonal-architecture.md) rule 07 (fewer than ~400 non-blank, non-test lines in total across `scripts/`, with a single I/O boundary) MAY skip layering and keep flat files in `scripts/src/`. Larger scripts MUST use the layering of agentme-edr-126 (`scripts/src/adapters/cli/<name>.ts` entry points, `scripts/src/app`, `scripts/src/shared`). No other threshold exists for skills, and tooling rule 06 never depends on size.

#### 08-skill-makefile-and-scripts-makefile

A skill that has `scripts/` MUST have a skill Makefile that delegates `lint`, `test` and `clean` to `scripts/Makefile` (`make -C scripts <target>`); its `clean` MUST also remove `dist`. Bundling per [_core-adr-policy-021](../../../_core/adrs/principles/021-skill-bundling.md) is optional (`_core-adr-policy-003`) and MUST NOT be used by a skill with `script-deps` or by a skill that lists such a skill in `DEPS`; flat bundling per [agentme-edr-006](006-flat-skill-bundling.md) has no such limit. Its Makefile keeps a `build: clean` target, because `xdrs-core lint` requires it, that only prints `not bundled` and creates no `dist`. The skill `test` MUST run the skill's entry point once from its repository path (a smoke command) in a skill without a bundle. `scripts/Makefile` owns lint, tests and module build and MUST follow [agentme-edr-303](../platform/303-common-targets.md) and [agentme-edr-304](../platform/304-tool-execution-and-scripting.md).

When a skill has a `build` target, it MUST bundle along its `DEPS` (dependencies built first, then copied) and copy the production dependencies of the scripts module into the bundle (JS: a fresh production `node_modules` install). Python bundles MUST vendor pure-Python dependencies; skills with native dependencies use the rule 04 preflight. A bundle MUST need nothing beyond the runtime and `npx`/`uvx`. `dist`, `.cache` and `node_modules` of skills MUST NOT be committed or published.

#### 09-root-cascade

The repository root Makefile `lint`, `test` and `clean` MUST run the same target in every skill Makefile of every scope except `_core`, sequentially, stopping at the first failure while echoing the failing skill; `lint` runs where a skill Makefile defines it. These targets MUST NOT run in parallel (`make -j`) because builds delete and rebuild shared `dist` folders.

#### 10-script-first-division-of-labour

A skill MUST use the LLM for identifying inputs, reasoning, connecting concepts, deciding complex flows, judging and testing results, creating plans and coordinating tasks. A well-defined task (defined input, deterministic processing, defined output) SHOULD be a script, for example validation, parsing, sorting, counting, deriving names, filling templates from data and fetching. Scripts make the skill faster, cheaper to run, testable and trustworthy; the LLM keeps the reasoning and the adaptation to diverse contexts.

#### 11-mandatory-script-steps

The following steps MUST be performed by a script, never by the LLM in chat, even when they look trivial:

- calculations: arithmetic, scoring, aggregation, date math, rounding, unit and currency conversion
- bulk data: generating or transforming files, tables or lists of more than ~10 records, or any set of records the LLM would otherwise emit one by one from other data
- financial operations, which MUST also follow [agentme-edr-105](../application/105-monetary-calculation-precision.md)

#### 12-llm-input-script-output-contract

Judgement MUST enter a script as structured input (flags, JSON, report cells). The script MUST validate it (ranges, enums, formats), exit non-zero with a clear message on invalid input, and SHOULD support `--json` output. The LLM MUST use the script output as is and MUST NOT override or recompute it; a disagreement is reported to the user. Scripts that write files MUST be idempotent and confined to the skill's run folder under `.tmp/[skill-name]/` per [_core-adr-policy-023](../../../_core/adrs/principles/023-skill-runtime-standards.md).

#### 13-script-failure-and-missing-scripts

When a script for a rule 11 step fails or cannot run, the skill MUST halt and report the command and the error, and MUST NOT fall back to computing in chat. When no packaged script exists for a rule 11 step, the skill MUST write a throwaway script in the OS temp dir per the work files rules of [_core-adr-policy-023](../../../_core/adrs/principles/023-skill-runtime-standards.md), run it, delete it when the run ends, and SHOULD propose packaging it as a tested script.

#### 14-script-steps-are-tested

Packaged scripts MUST be covered by unit tests per rule 06. Every `SKILL.test.md` scenario that exercises a script-owned step MUST include an assertion that the skill runs the command for that step and does not compute it in chat, per [agentme-edr-017](017-skill-testing.md).

#### 15-extract-templates-only-when-large

A skill MUST move a template, sample source file or reference block out of `SKILL.md` only when `SKILL.md` exceeds 2600 words and that block exceeds 400 words. Templates and sample files go to the skill's `.assets/` and reference rules go to `references/`, per [_core-adr-policy-003](../../../_core/adrs/principles/003-skill-standards.md). Below either threshold the block MUST stay inline, because each extra file costs a read and splits what the agent needs into separate places. The extracted file MUST be linked from the step that uses it, with one line saying when to read it. Count words with `wc -w` on the block's Markdown, code fences included.

## References

- [agentme-edr-006](006-flat-skill-bundling.md) - flat skill bundling and the dependency frontmatter keys
- [agentme-edr-105](../application/105-monetary-calculation-precision.md) - exact arithmetic for money in scripts
- [agentme-edr-017](017-skill-testing.md) - script-use assertions in `SKILL.test.md`
- [agentme-edr-020](020-skill-chat-and-report-output.md) - rendering and printing a skill's central output from JSON
- [agentme-edr-127](../application/127-external-system-adapter-skills.md) - external system contents skills built on this composition model
- [agentme-edr-126](../application/126-pragmatic-hexagonal-architecture.md) - layering and the size threshold
- [agentme-edr-101](../application/101-javascript-project-tooling.md) and [agentme-edr-103](../application/103-python-project-tooling.md) - language tooling for TypeScript and Python scripts
- [agentme-edr-121](../application/121-coding-best-practices.md) to [agentme-edr-125](../application/125-coding-abstraction-practices.md) - coding practices
- [agentme-edr-016](016-cross-language-module-structure.md) - module structure and README
- [agentme-edr-303](../platform/303-common-targets.md) and [agentme-edr-304](../platform/304-tool-execution-and-scripting.md) - Makefile targets and tool execution
- [_core-adr-policy-021](../../../_core/adrs/principles/021-skill-bundling.md) - skill bundling
- [_core-adr-policy-003](../../../_core/adrs/principles/003-skill-standards.md) - skill standards
- [_core-adr-policy-023](../../../_core/adrs/principles/023-skill-runtime-standards.md) - skill runtime standards
