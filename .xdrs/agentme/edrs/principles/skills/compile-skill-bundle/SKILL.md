---
name: compile-skill-bundle
description: >
  Compiles a skill with any folder structure, skill dependencies, monorepo script libraries and binary dependencies into one flat folder and zip (no subfolders, prefixed file names, SKILL.md with a generated pre-flight, bundling.json with git references) that works after unzipping on another machine, then verifies the bundle against the sources. Mechanical near-copy, no bundler. Activate when a skill must be distributed standalone, recompiled after its sources changed, checked for compilability, or when declaring skill-deps, script-deps and binary-deps in skill frontmatter.
metadata:
  author: flaviostutz
  version: "1.0.0"
  updated: 2026-12-21
  binary-deps: "node>=25, pnpm>=10, npm, git, zip, unzip, python3>=3.11=python"
---

## Overview

Turns one source skill into a self-contained flat bundle per [`agentme-edr-006`](../../006-flat-skill-bundling.md): a script plans, compiles and verifies; the LLM only reads the plan, resolves blockers and reviews the `SKILL.md` diff. Phases: read sources, plan changes, compile, check with source.

### Inputs

#### Required
- Path of the source skill folder (the folder holding its `SKILL.md`)

#### Optional
- `--skip-install` for a faster verify without the unzipped install and run
- Repository folder for `check` and `suggest-metadata`

### Outputs

#### Contents
- Run folder `.tmp/compile-skill-bundle/<skill>/` with `chat.md`, `report.md` and `report.json` (script-rendered, uncapped: full detail)
- Flat bundle folder `<skill>/`, `bundling.json` and `<skill>.zip` inside the run folder
- `SKILL.md.diff` of source versus compiled `SKILL.md` in the run folder (uncapped: full diff)
- Chat screen: `chat.md` printed unchanged, ending with `results-path: <run folder>/`

#### Changes
- None outside `.tmp/compile-skill-bundle/`; `suggest-metadata --write` edits source frontmatter only when asked

### Halt Conditions
- A required command is missing and the user declines to install it
- The plan has blockers the user cannot resolve in the source skill
- Verify fails and the failure cannot be fixed in the source or compiler settings
- The source skill is not inside a git repository

### User Interaction
- Pre-flight install choices for missing commands
- Approval before `suggest-metadata --write` and before editing source skills to clear blockers
- Review of linked-skill candidates that are not yet declared in `skill-deps`

### Runtime Requirements
- Commands listed in `binary-deps`; scripts run with `npx -y tsx@4.23.15`; network for `npm install --package-lock-only` and the verify install

## Instructions

`<skill-dir>` is this skill's folder. Keep every question and intermediate message <100 words. Run folder: `.tmp/compile-skill-bundle/<skill>/` (never files directly in `.tmp/compile-skill-bundle/`); the script creates it. Throwaway files go in the OS temp dir. Questions follow [`agentme-edr-003`](../../003-hitl-question-content.md).

The CLI prints `chat.md` and the `results-path:` line itself. After every `plan`, `compile`, `verify`, `status`, `check` or `suggest-metadata` run, print that screen unchanged (links at top and bottom stay as printed), then answer what the user asked; when a request needs no new run, answer without running again and do not reprint the screen. Silent mode only when the user or an invoking skill asks for it in that activation: print only the links and the `results-path:` line.

### Pre-flight

Stop at the first failing step and run nothing else until it passes.

1. For every command in `binary-deps` run `command -v <command>` and compare `<command> --version` with the minimum version. Python is checked as `python3`; `uv` also satisfies it.
2. For each missing or old command ask once: install with mise (`mise use -g <package>`), with Homebrew (`brew install <package>`) or the user installs it. Run an install command only after the user chose it, then repeat step 1. Stop when the user installs it themselves or declines.
3. When `<skill-dir>/scripts/node_modules/typescript` is missing, run `pnpm install --frozen-lockfile --prod --dir <skill-dir>/scripts`.

### Phase 1: Read sources

1. Run the plan (reads only, writes the report):

   ```bash
   npx -y tsx@4.23.15 <skill-dir>/scripts/src/adapters/cli/compile-skill-bundle.ts plan <path-to-source-skill>
   ```

2. Print the screen. Exit code 1 means blockers; exit code 2 means a usage error (fix the arguments).

### Phase 2: Plan changes

1. Resolve each blocker in the source skill, never in the bundle. The usual fixes:
   - link to another skill without `skill-deps`: add its `SKILL.md` path to `metadata.skill-deps`, or turn a see-also link into a plain name;
   - script import of a sibling library: add its `index.ts` to `metadata.script-deps`;
   - `__dirname`, `import.meta`, computed `require`, Python `__file__` or dotted `import a.b` without `as`: change the script to static paths and imports;
   - secret-like file or symlink on a reachable path: remove it from the reachable set;
   - two files flattening to one name, conflicting npm versions: rename or align them.
2. To propose dependency frontmatter for many skills, run `suggest-metadata [repo]` first (dry run), review the candidates with the user, then `suggest-metadata --write` to apply only the Makefile-derived values. Keys and rules: [`agentme-edr-006`](../../006-flat-skill-bundling.md) rules 02-04. For the whole repository run `check [repo]`.
3. Re-run `plan` until it reports no blockers. Warnings are listed in the screen and need no action.
4. When a bundle already exists, run `status <path-to-source-skill>`: it lists changed sources (by hash and `git diff --name-only <commit>`) so only those need a review.

### Phase 3: Compile

1. Run `compile <path-to-source-skill>` with the same command prefix. It writes the flat bundle, `bundling.json` and the zip, reuses unchanged files on a recompile, removes stale files and writes nothing when there are blockers.
2. Print the screen. Never edit files inside the bundle by hand: verify detects it and the next compile overwrites it. Fix the source and compile again.

### Phase 4: Check with source

1. Run `verify <path-to-source-skill>` (add `--skip-install` only when the user asked for a quick check). The script checks layout (files only), hashes, a mechanical diff of every file against its source modulo the recorded edits, that the sources did not change since the compile, links, imports, syntax of TypeScript and Python, and an unzipped run (`npm ci`, entry point `--help`, `uvx --from <dir> <cmd> --help`).
2. Print the screen. Exit code 1 lists failed checks: fix the cause in the source (or report a compiler defect) and repeat from Phase 3.
3. Read `SKILL.md.diff` from the run folder, the only file that may differ in meaning: it must show only the generated pre-flight, renamed paths and links turned into plain text. Report any other behaviour change and propose a fix, in a message <150 words.
4. The result is `<run folder>/<skill>.zip`: unzip it anywhere, then follow the pre-flight at the top of the bundled `SKILL.md`.

### Phase 5: Finish

1. Final summary <150 words: bundle path, zip path, blockers cleared, warnings and anything reviewed in the `SKILL.md.diff`. End the message with `results-path: .tmp/compile-skill-bundle/<skill>/`.

## Examples

- "Compile `get-github-contents` into a zip I can send to a colleague" - run plan, clear blockers, compile, verify and report the zip.
- "I changed `skill-commons`, which bundles need recompiling?" - run `status` per bundle, then compile the stale ones.
- "Declare the skill and script dependencies of all skills" - run `suggest-metadata`, review, then `--write`, then `check`.

## Edge Cases

- The skill sits in a repository without commits: the compile aborts because `bundling.json` needs a commit id; commit first.
- The skill has no dependencies: the bundle still gets the flat layout, `bundling.json` and the generated pre-flight.
- A Python skill needs a non-empty `__init__.py`: the compile blocks; move the code to a module.
- The user wants a bundler or a single file: out of scope, the bundle is a near-copy by design.

## Anti-Patterns

- **Mistake:** Editing a file inside the compiled folder to fix a problem.
  **Why it happens:** The fix is one line and the bundle is open in the editor.
  **Instead:** Fix the source and recompile; verify fails on hand-edited bundle files.
- **Mistake:** Summarizing or rewording the screen instead of printing it.
  **Why it happens:** The screen is long and a shorter version feels friendlier.
  **Instead:** Print `chat.md` unchanged and add a short answer after it.
- **Mistake:** Silencing a blocker by listing an unrelated skill in `skill-deps`.
  **Why it happens:** The plan stops until the declaration exists.
  **Instead:** Declare only skills the skill needs at runtime; turn see-also links into plain names.
- **Mistake:** Skipping verify because the compile succeeded.
  **Why it happens:** The compile screen already looks complete.
  **Instead:** Run verify; compile proves the files were written, verify proves they behave like the sources.

## References

- [agentme-edr-006 - Flat skill bundling](../../006-flat-skill-bundling.md)
- [agentme-edr-005 - Skill scripts and composition](../../005-skill-scripts-and-composition.md)
- [agentme-edr-020 - Skill chat and report output](../../020-skill-chat-and-report-output.md)
- [agentme-edr-003 - HITL question content](../../003-hitl-question-content.md)
- [_core-adr-policy-003 - Skill standards](../../../../../_core/adrs/principles/003-skill-standards.md)
- [_core-adr-policy-023 - Skill runtime standards](../../../../../_core/adrs/principles/023-skill-runtime-standards.md)
- [_core-adr-policy-021 - Skill bundling](../../../../../_core/adrs/principles/021-skill-bundling.md)
