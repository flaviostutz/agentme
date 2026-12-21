---
name: agentme-edr-policy-006-flat-skill-bundling
description: Defines how a skill with skill dependencies, monorepo script dependencies and binary dependencies is compiled into one flat, zippable folder (no subfolders, prefixed file names, bundling.json with git references, explicit preflight, no bundler), and the frontmatter keys skill-deps, script-deps and binary-deps and the reference rules source skills follow to stay compilable. Use when writing, reviewing or distributing a skill, declaring its dependencies, or compiling it with the compile-skill-bundle skill.
apply-to: All skills in the agentme scope and in any scope that directly or transitively follows or extends agentme
valid-from: 2026-12-21
---

# agentme-edr-policy-006: Flat skill bundling

## Context and Problem Statement

Skills grow dependencies on other skills, on monorepo libraries and on CLI tools, so copying one skill folder to another machine breaks it. The in-repo `dist/<dep>/` bundles of `_core-adr-policy-021` keep nested folders and forbid rewriting source.

Question: How is a complex skill compiled into a single flat folder that works after unzipping, and how are its dependencies declared?

## Decision Outcome

**Compile skills with a mechanical copy-and-rename into one flat folder, driven by dependency keys in the source `SKILL.md` frontmatter and recorded in `bundling.json`**

The skill `compile-skill-bundle` produces the bundle. It is a separate mechanism from `_core-adr-policy-021`, which stays valid for bundling-enabled skills; this policy does not use a bundler.

### Details

#### 01-no-bundler-near-copy

A flat bundle MUST be a near-copy of the sources: only file names, folder structure, static import specifiers, exact-match path literals and the `SKILL.md` links and commands change. Bundlers (esbuild and similar) MUST NOT be used, because they change the code that is verified and force a rebuild on every source change. The target machine installs dependencies itself (`npm ci` for TypeScript, `uvx` for Python). Dynamic path building in a script (computed paths, `import.meta`, `__dirname` joins) MUST be a compile blocker, never rewritten.

#### 02-frontmatter-dependency-keys

A source `SKILL.md` MUST declare dependencies in `metadata`, as comma-separated strings, only when it has them:

- `skill-deps`: relative paths from the skill folder to the `SKILL.md` of every skill it needs at runtime (activated in prose or imported by scripts), for example `"../refine-plan-mode/SKILL.md"`.
- `script-deps`: relative paths to the `index.ts` or `index.js` of every monorepo library its scripts import, for example `"../skill-commons/scripts/src/index.ts"`.
- `binary-deps`: commands that must exist on the machine, as `command`, `command>=version` or `command=package` when the install name differs, for example `"gh, node>=25, az=azure-cli"`. Minimum versions MUST match `.mise.toml`.

Paths MUST stay inside the repository. Skills mentioned only as "see also" MUST be plain names without a link and MUST NOT be listed.

#### 03-reference-rules

A skill MUST reference another skill's files only through its `SKILL.md` (a Markdown link plus a prose step per [agentme-edr-policy-005](005-skill-scripts-and-composition.md) rule 01) or its `index.ts`/`index.js` (an import). It MUST NOT mention any other file in another skill's folder. Paths in `SKILL.md` MUST be plain relative paths in code spans or links, never built by shell variables. A link to a skill MUST match an entry of `skill-deps`.

#### 04-makefile-derivation

The skill Makefile MUST derive `DEPS` and the script dependency list from the frontmatter, which is the single source of truth, with a plain `sed`, and MUST NOT redeclare them:

```make
DEPS := $(patsubst %/SKILL.md,%,$(shell sed -n 's/^ *skill-deps: *"\(.*\)"/\1/p' SKILL.md | tr ',' ' '))
SCRIPT_DEPS := $(shell sed -n 's/^ *script-deps: *"\(.*\)"/\1/p' SKILL.md | tr ',' ' ')
```

The `check-script-deps` target of agentme-edr-005 rule 03 MUST read `SCRIPT_DEPS` entries as index files. A library listed in `script-deps` needs a `skill-deps` entry only when the skill also activates it in prose.

#### 05-flat-layout-and-naming

A bundle MUST contain only files (no folders): `SKILL.md`, the reachable files, `package.json` and `package-lock.json` or `pyproject.toml`, and `bundling.json`. A file name is the source path relative to its owner folder with `/` replaced by `_` and a leading dot dropped:

- the primary skill: `references_x.md`, `scripts_src_main.ts`, `assets_logo.png`; `SKILL.md` keeps its name;
- a skill dependency: `<skill>_<path>`, for example `dep_SKILL.md`, `dep_scripts_src_run.ts`;
- a script dependency or an embedded policy: `<owner>_<path>`, the owner being the nearest folder with a `SKILL.md`, otherwise the top-level folder below the repository root, or the repository-relative path for policies, for example `skill-commons_scripts_src_index.ts`;
- Python modules: hyphens in the owner name become `_`.

Case is kept. A name collision MUST abort the compile.

#### 06-reachability-and-exclusions

A bundle MUST contain only files reachable from the primary `SKILL.md`: files linked or named by path in `SKILL.md` and embedded Markdown, and TypeScript or Python files reachable by static imports from the entry points and from `script-deps` indexes. Tests, `SKILL.test.md`, `Makefile`, lint and compiler configuration, `scripts/README.md`, `node_modules`, `.cache` and `dist` MUST be excluded. Secret-like files (`.env`, `*.pem`, `*.key`) and symlinks MUST abort the compile. Every unreachable or excluded file MUST be listed with its reason in `bundling.json`. Links in prose to files outside the skill folders (policies) MUST be embedded one level deep; links under a `## References` heading MUST become plain text and be listed as external references.

#### 07-bundling-json

`bundling.json` MUST record, so a recompile only checks what changed:

- the schema version, compiler version, compile time and primary skill name;
- per source repository: the absolute repository path, the remote URL without credentials, the commit id (`git rev-parse HEAD`) and a dirty flag;
- per skill: name, `metadata.version`, repository-relative path and role (`primary`, `skill-dep`, `script-dep`);
- per file: target name, repository-relative source path, SHA-256, last commit that touched the source, every edit (kind, before, after) with a comment saying why, and the excluded files;
- the merged manifest information and the preflight dependencies.

Running the compiler on an existing bundle MUST read `bundling.json`, use `git diff --name-only <commit>` over the recorded sources plus the hashes (which cover uncommitted edits), re-plan only the affected skills and reuse unchanged files.

#### 08-preflight

The compiled `SKILL.md` MUST start, right after the frontmatter, with a generated pre-flight section that:

1. checks every `binary-deps` command with `command -v` and its minimum version, including those of embedded skills;
2. asks, for each missing command, whether to install it with mise (`mise use -g <package>`), with Homebrew (`brew install <package>`) or whether the user installs it, and runs the command only after the user agrees;
3. runs `npm ci` (TypeScript) after asking once when `node_modules` is missing;
4. halts the whole skill, running nothing else, while any check still fails.

The preflight MUST be prose with exact commands, not a script, because `tsx` is not installed yet at that point.

#### 09-manifest-merge

The compiler MUST merge the script `package.json` files of all embedded skills into one (adding the pinned `tsx`) and generate `package-lock.json` with `npm install --package-lock-only`, or merge their `pyproject.toml` files into one root file listing `py-modules` and `[project.scripts]` entries. Conflicting versions of the same package MUST stop the compile for a decision.

#### 10-verification

After compiling, the compiler MUST verify the bundle against the sources: static checks (every link and import resolves inside the folder, no folders, every edit matches a recorded rule), syntax checks (the TypeScript compiler API of the pinned `typescript` package and Python `ast.parse`), a mechanical diff of every file against its source modulo recorded edits, and a run in an unzipped temp copy with a real install and one entry point. Only the `SKILL.md` diff MAY be reviewed by the LLM. The compile, plan, verify and status outputs MUST follow [agentme-edr-policy-020](020-skill-chat-and-report-output.md).

#### 11-repository-check

The root `make lint` MUST run the `check` command of `compile-skill-bundle` once for all skills: every `skill-deps` and `script-deps` path exists, `script-deps` entries are index files, links to skills match `skill-deps`, and no skill mentions files of another skill beyond rule 03.

## References

- [agentme-edr-policy-005](005-skill-scripts-and-composition.md) - skill scripts, `SCRIPT_DEPS` guard and composition
- [agentme-edr-policy-020](020-skill-chat-and-report-output.md) - compiler report output
- [_core-adr-policy-021](../../../_core/adrs/principles/021-skill-bundling.md) - the in-repo `dist` bundling this mechanism is separate from
- [_core-adr-policy-003](../../../_core/adrs/principles/003-skill-standards.md) - skill standards and frontmatter
