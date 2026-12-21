---
name: agentme-edr-policy-006-flat-skill-bundling
description: Defines how a skill is compiled into one flat, zippable folder (no subfolders, prefixed file names, bundling.json with git references, one merged generated Pre-flight, no bundler) driven by the xdrs-core dependency declarations deps-skills, deps-scripts, deps-res and deps-bin of _core-adr-policy-025, and the reference rules source skills follow to stay compilable. Use when writing, reviewing or distributing a skill, declaring its dependencies, or compiling it with the compile-skill-bundle skill.
apply-to: All skills in the agentme scope and in any scope that directly or transitively follows or extends agentme
valid-from: 2026-12-21
---

# agentme-edr-policy-006: Flat skill bundling

## Context and Problem Statement

Skills grow dependencies on other skills, on monorepo libraries, on XDRS resources and on CLI tools, so copying one skill folder to another machine breaks it. [_core-adr-policy-025](../../../_core/adrs/principles/025-skill-dependencies.md) standardizes how a skill declares and pre-flights those dependencies, and leaves bundling to other tools.

Question: How is a skill compiled into a single flat folder that works after unzipping, using only the core dependency declarations?

## Decision Outcome

**Compile skills with a mechanical copy-and-rename into one flat folder, driven by the `deps-*` keys of `_core-adr-policy-025` in the source `SKILL.md` and recorded in `bundling.json`**

The skill `compile-skill-bundle` produces the bundle, with no bundler. It reads the declarations, embeds what they name, and generates one merged Pre-flight from the declared binaries. This policy defines no dependency keys of its own.

### Details

#### 01-no-bundler-near-copy

A flat bundle MUST be a near-copy of the sources: only file names, folder structure, static import specifiers, exact-match path literals and the `SKILL.md` links and commands change. Bundlers (esbuild and similar) MUST NOT be used, because they change the code that is verified and force a rebuild on every source change. The target machine installs dependencies itself (`npm ci` for TypeScript, `uvx` for Python). Dynamic path building in a script (computed paths, `import.meta`, `__dirname` joins) MUST be a compile blocker, never rewritten.

#### 02-declarations-drive-the-bundle

The compiler MUST read only the keys of `_core-adr-policy-025` (`deps-skills`, `deps-scripts`, `deps-res`, `deps-bin`) and MUST block on the retired keys `skill-deps`, `script-deps` and `binary-deps` with a message naming the new key; there are no aliases. `deps-bin` entries are `name[>=version]` only, with no package suffix; install names live in the Pre-flight directions (rule 08). The frontmatter is the single source of truth; `.mise.toml`, the tool manager of this monorepo, SHOULD satisfy the declared minimum versions.

The bundle contains exactly what the declarations name: `deps-skills` (embedded as skill dependencies), `deps-scripts` (embedded as script dependencies) and `deps-res` (embedded one level deep). An Instruction link to a skill or resource that is not declared MUST be a compile blocker. Links elsewhere (Overview, Examples, References, prose mentions) are authoring-only per core rule 07: they MUST become plain text in the bundle and be listed as external references in `bundling.json`.

#### 03-reference-rules

A skill MUST reference another skill's files only through its `SKILL.md` (a Markdown link plus a prose step per [agentme-edr-policy-005](005-skill-scripts-and-composition.md) rule 01) or its `index.ts`/`index.js` (an import). It MUST NOT mention any other file in another skill's folder. Paths in `SKILL.md` MUST be plain relative paths in code spans or links, never built by shell variables. A link to a skill in `## Instructions` MUST match an entry of `deps-skills`.

#### 04-no-makefile-dependency-checks

A skill Makefile MUST NOT declare, derive or check dependencies (no `SCRIPT_DEPS`, `DEPS` or `check-script-deps`): the `deps-*` frontmatter keys are the only declaration, and they are verified by the core linter and by the `check` command of rule 11. A library listed in `deps-scripts` needs a `deps-skills` entry only when the skill also activates it in prose.

#### 05-flat-layout-and-naming

A bundle MUST contain only files (no folders): `SKILL.md`, the reachable files, `package.json` and `package-lock.json` or `pyproject.toml`, and `bundling.json`. A file name is the source path relative to its owner folder with `/` replaced by `_` and a leading dot dropped:

- the primary skill: `references_x.md`, `scripts_src_main.ts`, `assets_logo.png`; `SKILL.md` keeps its name;
- a skill dependency: `<skill>_<path>`, for example `dep_SKILL.md`, `dep_scripts_src_run.ts`;
- a script dependency or an embedded policy: `<owner>_<path>`, the owner being the nearest folder with a `SKILL.md`, otherwise the top-level folder below the repository root, or the repository-relative path for policies, for example `skill-commons_scripts_src_index.ts`;
- Python modules: hyphens in the owner name become `_`.

Case is kept. A name collision MUST abort the compile.

#### 06-reachability-and-exclusions

A bundle MUST contain only files reachable from the primary `SKILL.md`: files linked or named by path in the `## Instructions` of `SKILL.md` and of embedded Markdown, and TypeScript or Python files reachable by static imports from the entry points and from `deps-scripts` indexes. Tests, `SKILL.test.md`, `Makefile`, lint and compiler configuration, `scripts/README.md`, `node_modules`, `.cache` and `dist` MUST be excluded. Secret-like files (`.env`, `*.pem`, `*.key`) and symlinks MUST abort the compile. Every unreachable or excluded file MUST be listed with its reason in `bundling.json`. Declared `deps-res` files outside the skill folders (policies) MUST be embedded one level deep. Authoring links per rule 02 MUST NOT be followed.

#### 07-bundling-json

`bundling.json` MUST record, so a recompile only checks what changed:

- the schema version (2; a bundle of another schema MUST be rejected with a recompile-from-scratch error, with no migration), compiler version, compile time and primary skill name;
- per source repository: the absolute repository path, the remote URL without credentials, the commit id (`git rev-parse HEAD`) and a dirty flag;
- per skill: name, `metadata.version`, repository-relative path and role (`primary`, `skill-dep`, `script-dep`);
- per file: target name, repository-relative source path, SHA-256, last commit that touched the source, every edit (kind, before, after) with a comment saying why, and the excluded files;
- the authoring links turned into plain text, the merged manifest information and the merged `deps-bin`.

Running the compiler on an existing bundle MUST read `bundling.json`, use `git diff --name-only <commit>` over the recorded sources plus the hashes (which cover uncommitted edits), re-plan only the affected skills and reuse unchanged files.

#### 08-preflight

The compiled `SKILL.md` MUST have exactly one generated Pre-flight, as its first step per core rule 09, replacing the Pre-flight of every source skill. It is built from the merged `deps-bin` of the primary and all embedded skills (the highest minimum per command wins) and MUST:

1. name every merged entry verbatim and check it per core rule 09 (`command -v`, then the minimum version);
2. carry the install directions of core rule 15, harvested from the source Pre-flights. Each source Pre-flight MUST give one list item per declared binary, starting with the entry verbatim in a code span, for example ``- `az>=2.60`: installed as `azure-cli`. Options: ...``. A declared binary without an item MUST be a compile blocker;
3. offer to run an install option only after the user agrees, re-check afterwards, and on a remaining failure halt per core rule 10 unless the user explicitly says to proceed anyway;
4. run the install step of core rule 14: `npm ci` when `node_modules` is missing (TypeScript), and for Python `uv>=0.3` with the note that `uvx` installs on demand.

The Pre-flight MUST be prose with exact commands, not a script, because `tsx` is not installed yet at that point. It does not check embedded files, which exist by construction. The compiled frontmatter MUST drop `deps-skills`, `deps-scripts` and `deps-res` and keep the merged `deps-bin` (plus `npm` or `uv>=0.3`).

#### 09-manifest-merge

The compiler MUST merge the script `package.json` files of all embedded skills into one (adding the pinned `tsx`) and generate `package-lock.json` with `npm install --package-lock-only`, or merge their `pyproject.toml` files into one root file listing `py-modules` and `[project.scripts]` entries. Conflicting versions of the same package MUST stop the compile for a decision.

#### 10-verification

After compiling, the compiler MUST verify the bundle against the sources: static checks (every link and import resolves inside the folder, no folders, every edit matches a recorded rule), syntax checks (the TypeScript compiler API of the pinned `typescript` package and Python `ast.parse`), a mechanical diff of every file against its source modulo recorded edits, and a run in an unzipped temp copy with a real install and one entry point. Only the `SKILL.md` diff MAY be reviewed by the LLM. The compile, plan, verify and status outputs MUST follow [agentme-edr-policy-020](020-skill-chat-and-report-output.md).

#### 11-repository-check

The root `make lint` MUST run the `check` command of `compile-skill-bundle` once for all skills. It reports what `plan` would block, without writing anything: retired keys, undeclared Instruction links, declared files that do not exist, `deps-bin` entries without a direction item, imports of files of another skill that `deps-scripts` does not list, and the script library layering of [agentme-edr-policy-005](005-skill-scripts-and-composition.md) rule 03 (re-export file missing, library imported from another file, library declaring `deps-scripts`). Skills under `_core` and `_local` are skipped: the first is read-only and the second is never distributed. The declaration rules of core 025 itself belong to the core linter.

#### 12-compile-notes

Every inline merge, insertion or change the compiler makes in the bundled `SKILL.md` MUST be marked with `<!-- compile-note: ... -->` and recorded as an edit comment in `bundling.json`, so a recompile can tell generated text from source text.

## References

- [agentme-edr-policy-005](005-skill-scripts-and-composition.md) - skill scripts, script library layering and composition
- [agentme-edr-policy-020](020-skill-chat-and-report-output.md) - compiler report output
- [_core-adr-policy-025](../../../_core/adrs/principles/025-skill-dependencies.md) - the dependency declarations and Pre-flight this policy builds on
- [_core-adr-policy-003](../../../_core/adrs/principles/003-skill-standards.md) - skill standards and frontmatter
