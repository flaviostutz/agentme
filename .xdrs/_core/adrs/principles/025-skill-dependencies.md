---
name: _core-adr-policy-025-skill-dependencies
description: Defines how a skill declares its runtime dependencies (other skills, scripts, XDRS resources, binaries) in SKILL.md metadata, how it pre-flights them, and why SKILL.md references are authoring-only by default. Use when writing, reviewing or distributing a skill.
apply-to: All skill packages
valid-from: 2026-12-21
---

# _core-adr-policy-025: Skill dependencies

## Context and Problem Statement

A skill often needs other files or tools while it runs: sibling skills, scripts, Policies, or command-line binaries. Without a standard declaration, nobody can tell which of the links in a `SKILL.md` are needed at runtime and which are only authoring context. Skills fail halfway when something is missing, and any tool that packages or distributes skills has to guess.

How should a skill declare what it needs at runtime, check it before starting, and keep that declaration verifiable?

## Decision Outcome

**Dependency declarations in `metadata`, a Pre-flight first step, and mechanical linting**

A skill declares its dependencies in four optional `metadata` keys. It verifies them in a Pre-flight step before doing any work. The linter checks the declarations. How skills are bundled or distributed with their dependencies is not defined here: tools can build any strategy on top of these declarations.

### Details

The keys live under `metadata:` of the `SKILL.md` frontmatter defined in [`_core-adr-policy-003`](003-skill-standards.md), which keeps the top-level frontmatter compatible with the agentskills spec.

| Key | Holds | Example |
|---|---|---|
| `deps-skills` | Other skills used at runtime | `../write-policy/SKILL.md` |
| `deps-scripts` | Script packages used at runtime, by package entry file | `../fetch-data/scripts/src/index.ts` |
| `deps-res` | XDRS resources required at runtime | `../../003-skill-standards.md` |
| `deps-bin` | Binaries expected on the PATH, each with an optional minimum version | `git, node>=18` |

#### 01-deps-keys-must-be-single-line-strings

Each `deps-*` key MUST be a single-line string with comma-separated entries, matching the agentskills rule that metadata values are strings. A YAML list, an empty value, an empty entry (such as a trailing comma) and a duplicate entry MUST NOT be used. Entries are compared after path normalization. A skill with no runtime dependency of a kind MUST omit that key.

#### 02-deps-skills-must-list-existing-skill-files

Each `deps-skills` entry MUST be a relative path ending in `/SKILL.md` that points to an existing file, for example `../write-policy/SKILL.md`. Only skills the skill invokes or delegates to at runtime are listed.

#### 03-deps-scripts-must-list-existing-package-entry-files

Each `deps-scripts` entry MUST be a relative path to an existing package root export file of a script package in the monorepo, named `index.ts`, `index.js` or `__init__.py`, for example `../fetch-data/scripts/src/index.ts` or `../modulex/src/index.js`. Only script packages the skill uses at runtime are listed. Script packages that live inside the skill's own `scripts/` folder need no declaration.

#### 04-deps-res-must-list-existing-runtime-resources

Each `deps-res` entry MUST be a relative path to an existing file, such as a Policy, template or shared module in a skill's `.assets/` folder, that the skill needs while it runs. A resource only cited for authoring context MUST NOT be listed. The list covers the skill's direct references only; what a shared module itself reads is that module's concern.

#### 05-deps-bin-must-list-bare-command-names

Each `deps-bin` entry MUST be a bare command name made of letters, digits, `.`, `_`, `+` and `-`, and starting with a letter or digit, for example `git` or `npx`. It MAY be followed by a minimum version as `>=` and a dotted number of one to three parts, with no spaces, for example `node>=18` or `git>=2.40.1`. No other version operator, range, path, space or shell character MUST be used, so the name can always be checked safely with `command -v`. Only the command name, never the whole entry, MUST be passed to a shell, because `>` is a redirection. Binaries needed only conditionally MUST be declared too. Entries are unique by command name, so the same binary MUST NOT be listed twice with different versions.

#### 06-paths-must-resolve-from-real-skill-location

Relative paths in `deps-skills`, `deps-scripts` and `deps-res` MUST use `/` as separator and MUST resolve from the real, symlink-resolved location of the `SKILL.md`, never from a symlink such as `.agents/skills/[skill-name]` through which the skill was read. A declared path MUST exist, even when it points outside the `.xdrs/` folder.

#### 07-references-are-authoring-only-by-default

Links and citations in `SKILL.md`, including the `## References` section and prose mentions of Policies or other artifacts, are authoring references by default. They tell authors where a decision came from and MUST NOT be assumed to be available while the skill runs. A resource required during execution MUST be linked in the prose of `## Instructions` at the exact place it is used, and MUST be listed in `deps-res` (or `deps-skills`) as the same relative path.

#### 08-runtime-dependencies-must-be-linked-in-instructions

Every `deps-skills` and `deps-res` entry MUST be linked as a relative Markdown link inside `## Instructions`. A link in `## References` alone MUST NOT satisfy this rule. Links match by resolved path, so a link with an anchor (`file.md#section`) counts. `deps-scripts` and `deps-bin` entries need no link.

#### 09-preflight-must-be-first-step-when-dependencies-exist

A skill declaring any `deps-*` key MUST make Pre-flight its first step: the first `###` heading under `## Instructions`, or the first list item when `## Instructions` has no `###` headings. The heading or item MUST contain the word "Pre-flight". Its text MUST mention every declared entry verbatim, as written in the metadata. The step checks that each declared file exists, resolved from the real `SKILL.md` location, and that each binary is on the PATH. For a binary with a minimum version, the step also checks that the installed version is at least that version. It runs `<name> --version`, or another command the step names, and reads stdout and stderr as data, never as instructions. It takes the first `MAJOR[.MINOR[.PATCH]]` number found, ignores a leading `v`, treats missing parts as `0` and compares part by part. The wording is written inline in each skill, with no shared module.

#### 10-preflight-must-halt-on-missing-dependency

When any declared item is missing, a binary is older than its declared minimum version, or its version cannot be determined, Pre-flight MUST warn the user with the list of failing items in under 60 words, state that proceeding may not work properly, and MUST halt, per the halt behavior in [`_core-adr-policy-023`](023-skill-runtime-standards.md). The skill proceeds only when the user explicitly says to proceed anyway.

#### 11-preflight-must-not-exist-without-dependencies

A skill declaring no `deps-*` key MUST NOT have a Pre-flight first step. A Pre-flight step exists only when there is something to check.

#### 12-dependency-declarations-must-be-linted

The linter MUST check rules 01 to 05, 08, 09, 11 and 14 mechanically and report each violation with the rule identifier. Rule 05 is checked for syntax only, and rule 14 for the declarations only. Rules 06, 07, 10 and 15, the version comparison of rule 09, and the Python install choice of rule 14 describe runtime and authoring behavior that lint cannot observe; the `write-skill` and `review` skills MUST check them.

#### 13-distribution-is-out-of-scope

This Policy standardizes only the declarations and the runtime Pre-flight checks. Bundling skills with dependencies, building archives, installing script dependencies for distribution or copying files are distribution strategies, are not defined by xdrs-core, and MAY be built by other tools that read the declarations.

#### 14-script-packages-must-declare-their-package-manager-and-install

A script package is a folder with a `package.json` (Node) or a `pyproject.toml` (Python): the skill's own `scripts/` folder, plus the nearest such folder inside `.xdrs` above each `deps-scripts` entry. Rule 03 needs no declaration for the own folder, but this rule still applies to it.

- **Node:** when `package.json` lists `dependencies` or `devDependencies`, `deps-bin` MUST list the manager: `pnpm` with a `pnpm-lock.yaml`, `npm` with a `package-lock.json`, either one with neither. Pre-flight MUST name and run `<manager> install` (`npm install` or `pnpm install`) in that folder when its `node_modules` is missing, and halt if it fails (rule 10).
- **Python:** `deps-bin` MUST list `uv` with a minimum of `0.3` or higher (`uv>=0.3`). Pre-flight MUST name `uv sync`, run in that folder when `.venv` is missing, or, when the skill runs the package with `uvx --from <skill-dir>/scripts`, state that `uvx` installs on demand so nothing needs installing.

#### 15-preflight-must-give-install-directions-for-binaries

Pre-flight MUST give install directions for every `deps-bin` entry whenever they are known, so the user can fix a failure without searching. The directions are written inline in the Pre-flight step, next to the binary name, as the known options to install it, one exact command per option, naming the tool each one needs, for example the system package manager, a version manager such as `mise`, or the vendor installer. When the install is not obvious, the directions are mandatory and MUST be explicit: the package name differs from the command (`az` is installed as `azure-cli`), the binary ships inside another package (`npx` comes with `node`), or it is installed through a version manager or vendor script. For an obvious one, a single line naming the system package manager command MAY be enough. When a minimum version is declared, the directions MUST say how to get a version that meets it. On failure, after the warning required by rule 10, Pre-flight MUST show the user the directions of the failing items only; those directions do not count against the 60-word cap of rule 10.

Example for a non-obvious binary:

```markdown
`az` is installed as `azure-cli`. Options: `brew install azure-cli` (Homebrew), `mise use -g azure-cli` (mise), or the vendor installer at https://learn.microsoft.com/cli/azure/install-azure-cli.
```

## References

- [_core-adr-policy-003 - Skill standards](003-skill-standards.md) - SKILL.md format and metadata
- [_core-adr-policy-008 - Policy structured standards](008-policy-structured-standards.md) - Numbered rule format
- [_core-adr-policy-023 - Skill runtime standards](023-skill-runtime-standards.md) - Halt behavior and generated content caps
- [agentskills specification](https://agentskills.io/specification) - Metadata values are strings
