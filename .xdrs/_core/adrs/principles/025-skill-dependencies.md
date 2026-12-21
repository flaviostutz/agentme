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
| `deps-bin` | Binaries expected on the PATH | `git, npx` |

#### 01-deps-keys-must-be-single-line-strings

Each `deps-*` key MUST be a single-line string with comma-separated entries, matching the agentskills rule that metadata values are strings. A YAML list, an empty value, an empty entry (such as a trailing comma) and a duplicate entry MUST NOT be used. Entries are compared after path normalization. A skill with no runtime dependency of a kind MUST omit that key.

#### 02-deps-skills-must-list-existing-skill-files

Each `deps-skills` entry MUST be a relative path ending in `/SKILL.md` that points to an existing file, for example `../write-policy/SKILL.md`. Only skills the skill invokes or delegates to at runtime are listed.

#### 03-deps-scripts-must-list-existing-package-entry-files

Each `deps-scripts` entry MUST be a relative path to an existing package root export file of a script package in the monorepo, named `index.ts`, `index.js` or `__init__.py`, for example `../fetch-data/scripts/src/index.ts` or `../modulex/src/index.js`. Only script packages the skill uses at runtime are listed. Script packages that live inside the skill's own `scripts/` folder need no declaration.

#### 04-deps-res-must-list-existing-runtime-resources

Each `deps-res` entry MUST be a relative path to an existing file, such as a Policy, template or shared module in a skill's `.assets/` folder, that the skill needs while it runs. A resource only cited for authoring context MUST NOT be listed. The list covers the skill's direct references only; what a shared module itself reads is that module's concern.

#### 05-deps-bin-must-list-bare-command-names

Each `deps-bin` entry MUST be a bare command name made of letters, digits, `.`, `_`, `+` and `-`, and starting with a letter or digit, for example `git` or `npx`. Paths, spaces and shell characters MUST NOT be used, so a name can always be checked safely with `command -v`. Binaries needed only conditionally MUST be declared too.

#### 06-paths-must-resolve-from-real-skill-location

Relative paths in `deps-skills`, `deps-scripts` and `deps-res` MUST use `/` as separator and MUST resolve from the real, symlink-resolved location of the `SKILL.md`, never from a symlink such as `.agents/skills/[skill-name]` through which the skill was read. A declared path MUST exist, even when it points outside the `.xdrs/` folder.

#### 07-references-are-authoring-only-by-default

Links and citations in `SKILL.md`, including the `## References` section and prose mentions of Policies or other artifacts, are authoring references by default. They tell authors where a decision came from and MUST NOT be assumed to be available while the skill runs. A resource required during execution MUST be linked in the prose of `## Instructions` at the exact place it is used, and MUST be listed in `deps-res` (or `deps-skills`) as the same relative path.

#### 08-runtime-dependencies-must-be-linked-in-instructions

Every `deps-skills` and `deps-res` entry MUST be linked as a relative Markdown link inside `## Instructions`. A link in `## References` alone MUST NOT satisfy this rule. Links match by resolved path, so a link with an anchor (`file.md#section`) counts. `deps-scripts` and `deps-bin` entries need no link.

#### 09-preflight-must-be-first-step-when-dependencies-exist

A skill declaring any `deps-*` key MUST make Pre-flight its first step: the first `###` heading under `## Instructions`, or the first list item when `## Instructions` has no `###` headings. The heading or item MUST contain the word "Pre-flight". Its text MUST mention every declared entry verbatim, as written in the metadata. The step checks that each declared file exists, resolved from the real `SKILL.md` location, and that each binary is on the PATH. The wording is written inline in each skill, with no shared module.

#### 10-preflight-must-halt-on-missing-dependency

When any declared item is missing, Pre-flight MUST warn the user with the list of missing items in under 60 words and MUST halt, per the halt behavior in [`_core-adr-policy-023`](023-skill-runtime-standards.md). The skill proceeds only when the user explicitly says to proceed anyway.

#### 11-preflight-must-not-exist-without-dependencies

A skill declaring no `deps-*` key MUST NOT have a Pre-flight first step. A Pre-flight step exists only when there is something to check.

#### 12-dependency-declarations-must-be-linted

The linter MUST check rules 01 to 05, 08, 09 and 11 mechanically and report each violation with the rule identifier. Rules 06, 07 and 10 describe runtime and authoring behavior that lint cannot observe; the `write-skill` and `review` skills MUST check them.

#### 13-distribution-is-out-of-scope

This Policy standardizes only the declarations. Bundling skills with dependencies, building archives, installing script dependencies or copying files are distribution strategies, are not defined by xdrs-core, and MAY be built by other tools that read the declarations.

## References

- [_core-adr-policy-003 - Skill standards](003-skill-standards.md) - SKILL.md format and metadata
- [_core-adr-policy-008 - Policy structured standards](008-policy-structured-standards.md) - Numbered rule format
- [_core-adr-policy-023 - Skill runtime standards](023-skill-runtime-standards.md) - Halt behavior and generated content caps
- [agentskills specification](https://agentskills.io/specification) - Metadata values are strings
