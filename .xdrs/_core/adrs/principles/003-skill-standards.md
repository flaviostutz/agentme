---
name: _core-adr-policy-003-skill-standards
description: Defines skill package standards including structure, SKILL.md format, script standards, and co-location with XDRS packages. Use when creating or reviewing skills.
apply-to: All skill packages
valid-from: 2025-01-01
---

# _core-adr-policy-003: Skill standards

## Context and Problem Statement

Teams and AI agents benefit from reusable, discoverable procedural packages that encode specific expertise or behaviors. Without a standard, these "skills" accumulate inconsistently across repositories, making them hard to find, validate, or share.

A skill may describe a procedure performed exclusively by a human today but that is expected to be partially or fully automated by an AI agent in the future. Defining skills in a single, shared format from the start allows them to evolve along that automation gradient without restructuring.

How should skills be authored, structured, and organized within a project so that they are consistent, readable by humans and LLMs alike, and easy to discover?

## Decision Outcome

**agentskills-compatible skill packages, co-located with XDRS**

Skills follow the [agentskills](https://agentskills.io/specification) open format and live inside the XDRS subject folder under a `skills/` sub-directory. Each skill occupies its own package folder named after the skill itself, without the numeric prefix used by other XDRS document types.

A skill MAY target a human operator, an AI agent, or both. Instructions MUST be written imperatively and at a level of detail that either a person or an agent can follow without additional context. This design allows a skill to start as a human-only procedure and evolve — incrementally — toward partial or full AI automation without restructuring the document.

### Details

**Automation gradient**
Skills exist on a spectrum from fully manual (human-only) to fully automated (agent-only). A skill SHOULD be written so it can be executed at any point on that spectrum:
- Human reads and follows each step manually.
- Human delegates some steps to an AI assistant.
- An AI agent executes the skill autonomously.

Write instructions so that each step is unambiguous and self-contained. Avoid implicit knowledge that only a human or only an AI would have.

**Relation with Policies, Research, and Articles**
Skills are procedures, Policies are guardrails and decisions, Research documents capture the explored option space and findings behind a decision, and Articles are synthetic views that combine information from multiple artifacts.
Skills MUST link back and forth to their related Policies when the relationship is direct, and link to related Research or Articles when they provide important context.
- Skills are task-based artifacts. They SHOULD have a clear starting trigger, an expected end result, and enough detail for a human or agent to verify that the task finished correctly.
- A skill is not policy by itself. If following a skill is REQUIRED, that obligation MUST come from a Policy or another explicit policy that references the skill.
- When a skill reads, operationalizes, or enforces Policies, it MUST evaluate the Policy metadata first. `valid-from:` determines the convergence date for adoption, `apply-to:` determines whether the decision fits the current task context, and the decision text itself determines any remaining boundaries. All documents present in the collection are considered active. Skills MUST NOT treat out-of-window or out-of-scope Policies as current requirements.
- Skills and Policies have a many-to-many relationship: one skill MAY operationalize multiple Policies, and one Policy MAY be executed through multiple skills in different contexts.

Place a skill under the XDRS type that matches the nature of the activity the skill performs:
- **EDR skills** - engineering workflows, tool usage, coding procedures, implementation how-tos (e.g. how to design a webpage, how to run a CI pipeline, how to debug a service)
- **ADR skills** - architectural evaluation, pattern compliance checks, technology selection guidance (e.g. how to review an architecture diagram, how to assess API design)
- **BDR skills** - business process execution, market analysis, operations procedures, business rules

The `[subject]` component in the folder path MUST be one of the allowed subjects for the chosen type. The required list of allowed subjects per type is defined in `_core-adr-policy-001`.

Quick test:
- "Is the skill about *how to implement or operate* something?" → EDR.
- "Is the skill about *how to evaluate or decide on* architecture?" → ADR.
- "Is the skill about *how to execute a business process, policy, or market activity*?" → BDR.

**Folder layout**

```
.xdrs/
  [scope]/
    [type]/
      [subject]/
        skills/
          [skill-name]/
            SKILL.md              # required
            scripts/              # optional: executable scripts the agent may run
            references/           # optional: detailed reference material
            .assets/               # optional: images, templates, data files, and other local resources
```

Examples:
- `.xdrs/_core/adrs/principles/skills/code-review/SKILL.md`
- `.xdrs/business-x/edrs/devops/skills/ci-pipeline-debug/SKILL.md`
- `.xdrs/_local/adrs/principles/skills/my-nice-skill/SKILL.md`

Multiple skills under the same `[subject]/skills/` folder MAY share common instruction modules through a sibling `.assets/` directory placed directly under `skills/` (not inside any individual skill package) — for example `skills/.assets/shared-check.md`, referenced with a relative link from any skill in that folder. This keeps shared procedures DRY without duplicating instructions across skills.

A skill's own `.assets/` folder and the shared `skills/.assets/` folder are exempt from orphan-asset tracking: their files do not need to be linked from `SKILL.md`, because they may hold scripts, templates, installed dependencies (e.g., `node_modules/`), or other runtime resources used by the skill. The shared `skills/.assets/` folder is the exception for scripts: it MUST hold only non-executable instruction modules (Markdown, templates), and a script needed by two skills is copied into each skill. When `SKILL.md` does link to an asset, the link MUST point either to the skill's own `.assets/` folder or to the shared `../.assets/` folder.

**Skill dependencies**

A skill declares what it needs at runtime in optional `metadata` keys (`deps-skills`, `deps-scripts`, `deps-res`, `deps-bin`) and checks them in a Pre-flight first step that gives install directions for each binary; binaries may carry a `>=` minimum version, and script packages with dependencies add their package manager (`npm`, `pnpm` or `uv`) and its install step. Links in `SKILL.md` are authoring references unless declared as dependencies. The rules, including linting, are defined in [`_core-adr-policy-025`](025-skill-dependencies.md). Bundling or distributing skills with their dependencies is outside this repository's standards.

**Directory roles**

| Path | Purpose |
|---|---|
| `SKILL.md` | Required entry point: frontmatter + instructions. |
| `scripts/` | Optional executable scripts the agent may run. |
| `references/` | Optional deep reference material split out of `SKILL.md`. |
| `.assets/` | Optional images, templates, scripts, dependencies, and other local resource files. Not subject to orphan-asset tracking. |

**Skill naming**

Unlike Policies, Research, Articles, and Initiatives, skill packages are not auto-numbered. A skill is identified by a descriptive name, keeping it compatible with the wider agentskills ecosystem, where clients (including this framework's own agentskills-format consumers) expect a plain descriptive identifier rather than an auto-generated sequence number. The name MAY still contain digits, including as a prefix, when that is simply part of the descriptive name (e.g., `2fa-setup`). Each skill name MUST be unique within its `scope/type/subject/skills/` namespace; check for an existing skill with the same name before creating a new one.

**SKILL.md format** (agentskills spec)

```
---
name: [skill-name]              # required: matches the folder name exactly; max 64 chars
description: >            # required: what the skill does AND when to activate it; max 1024 chars (SHOULD stay near 250 when the trigger can be stated that tightly)
  Concise explanation of the skill and the situations in which an agent should load it.
license: <license>        # optional
permissions:              # optional: tools the skill declares it needs, from a closed vocabulary
  - shell                        # shell | network | file_read | file_write | env | mcp
metadata:                 # required
  author: <team-or-person>       # required
  version: "1.0.0"                # required: full semantic versioning
  updated: YYYY-MM-DD              # required: date of the last material content change
  sync-date: YYYY-MM-DD            # optional, opt-in: date of the last verification with other entities (see _core-adr-policy-024)
  deps-skills: "../other-skill/SKILL.md"   # optional: runtime dependencies, comma-separated strings (see _core-adr-policy-025)
  deps-scripts: "../other-skill/scripts/src/index.ts"   # optional
  deps-res: "../../003-skill-standards.md"   # optional
  deps-bin: "git>=2.30, npx"       # optional: binaries on the PATH, each with an optional >= minimum version
---

## Overview

Brief description of the skill goal.

### Inputs

#### Required
- Bare minimum the skill needs to start working, one bullet per item, or "None".

#### Optional
- Extra helpful context the skill can use if given, one bullet per item, or "None".

### Outputs

#### Contents
- Generated files or chat-delivered results, one bullet per item, or "None" (e.g., `Release notes (<300 words)`).

#### Changes
- External system mutations or persistent workspace files changed by the main objective, one bullet per item, or "None". Never list work files under `.tmp/`.

### Halt Conditions
- Specific triggers that make the skill stop before completing, one bullet per item, or "None".

### User Interaction

Optional section: human-in-the-loop (HITL) exchanges during execution — a clarifying question or
an approval gate — one bullet per item, or "None". Omit this section entirely when none apply.

### Runtime Requirements

Optional section: tooling, network access, or environment prerequisites beyond the LLM itself,
one bullet per item. Omit this section entirely when none apply.

## Instructions

Step-by-step instructions the agent should follow. State one clearly recommended approach first when several are viable; note alternatives briefly afterward.

## Examples

Concrete input/output examples that illustrate correct behavior.

## Edge Cases

Known gotchas and how to handle them.

## Anti-Patterns

At least 3 entries, each grounded in a real observed mistake:
- **Mistake:** what an agent or author incorrectly did.
  **Why it happens:** the reasoning or shortcut that leads there.
  **Instead:** the correct approach.
```

Rules:
- The `name` field MUST match the folder name exactly (e.g., `code-review`). This keeps skill identifiers simple and aligned with the filesystem hierarchy.
- The directory name and the `name:` field MUST contain only lowercase alphanumeric characters and hyphens (e.g., `code-review`, `2fa-setup`).
- `metadata` is REQUIRED. `metadata.version` MUST use full semantic versioning (`MAJOR.MINOR.PATCH`, e.g. `1.0.0`), consistent with [`_core-adr-policy-005`](005-semantic-versioning-for-xdrs-packages.md); `metadata.author` MUST be non-empty; `metadata.updated` MUST be an ISO `YYYY-MM-DD` date, refreshed whenever the skill's content materially changes.
- `metadata.sync-date` is OPTIONAL and follows [`_core-adr-policy-024`](024-sync-date-frontmatter.md); it is distinct from `metadata.updated`, which records content changes only.
- `metadata.deps-skills`, `metadata.deps-scripts`, `metadata.deps-res` and `metadata.deps-bin` are OPTIONAL and follow [`_core-adr-policy-025`](025-skill-dependencies.md).
- `permissions` is OPTIONAL: a top-level YAML list (block or inline form) of the tool scope the skill declares, each item from the closed vocabulary `shell`, `network`, `file_read`, `file_write`, `env`, `mcp`. When present it MUST be non-empty with no duplicates; omit the key to declare nothing. It is declarative only and the host runtime enforces it. An agent or a scanner such as SkillSpector reads it to compare with the capabilities the skill's scripts use.
- `description` SHOULD stay near 250 characters when the activation trigger can be stated that tightly, even though the hard cap remains 1024 characters — it is loaded into context on every activation scan.
- `## Overview` SHOULD state the task objective, expected outcome, and relevant prerequisites or tools when they matter, and MUST contain nested subsections, in order, for `### Inputs`, `### Outputs`, `### Halt Conditions`, then the optional `### User Interaction` and `### Runtime Requirements`.
- `### Inputs` MUST contain `#### Required` (the bare minimum needed to invoke the skill) then `#### Optional` (helpful extra context), in that order.
- `## Instructions` is REQUIRED. It SHOULD state one clearly recommended approach first when multiple are viable, noting alternatives briefly afterward, and SHOULD include verification steps or acceptance criteria at the end of the task or major phases.
- `## Examples` SHOULD include 2-3 example prompts a user could give as input, alongside a short description of what to expect during execution and as output for each.
- `### Outputs` covers only end-objective results, not intermediary items, and MUST contain `#### Contents` (generated files or chat-delivered results) then `#### Changes` (external system mutations or persistent workspace files changed by the main objective, never `.tmp/` work files), in that order. Chat-only skills MUST declare "None".
- `### Halt Conditions` MUST list this skill's specific stop-before-completing triggers, grounded in at least missing required input, dubious/ambiguous input, and insufficient agent confidence — distinct from `## Edge Cases` (activation/boundary conditions) and `## Anti-Patterns` (execution mistakes). A partial or empty result the skill still finishes and returns belongs in `### Outputs`, not `### Halt Conditions`.
- `### User Interaction` is OPTIONAL: documents human-in-the-loop (HITL) exchanges during execution — a clarifying question or an approval gate — distinct from `### Halt Conditions` (which stop execution rather than pause-and-resume it) and `### Runtime Requirements` (static prerequisites, not an interactive exchange); omit the section entirely when the skill has none.
- `### Runtime Requirements` is OPTIONAL: free-form bullets for tooling, network, or environment prerequisites beyond the LLM itself; omit the section entirely when none apply.
- Every bullet in `#### Required`, `#### Optional`, `#### Contents`, `#### Changes`, `### Halt Conditions`, and `### User Interaction` MUST be under 20 words, or the section MUST contain a single "None" bullet instead.
- `## Anti-Patterns` is REQUIRED with a minimum of 3 entries, each naming a Mistake, Why it happens, and the correct approach Instead, grounded in real observed issues rather than theoretical ones. Keep it distinct from `## Edge Cases`: Edge Cases are activation/boundary conditions, Anti-Patterns are execution mistakes.
- Key recommendations MAY be tagged `[PROVEN]`, `[RECOMMENDED]`, or `[EXPERIMENTAL]` when a skill offers several viable approaches at different confidence levels.
- For diagram format preferences and non-Markdown asset rules, see [`_core-adr-policy-020`](020-media-and-asset-standards.md).
- `SKILL.md` MUST stay under 7000 words. Move lengthy reference material to `references/`; each `references/*.md` file MUST stay under 4000 words, splitting further when a single file grows unwieldy.
- A `SKILL.md` reaching 6300 words and a `references/*.md` file reaching 3600 words (90% of each hard cap, body without frontmatter) MUST be split instead of squeezed under the cap: an edit that does not reduce the word count MUST first move content to a new `references/` file or a new skill, updating every inbound link. Each resulting file SHOULD end well below the threshold.
- Use relative paths for all links; MUST NOT use absolute paths starting with `/`.
- File names MUST be lowercase.
- MUST NOT use emojis in skill content.

**Script standards**

When a skill includes `scripts/`:
- SHOULD use the language already used by the consuming project when known, rather than mandating one language repo-wide.
- MUST avoid non-essential external dependencies, or document install steps in `SKILL.md` when unavoidable.
- SHOULD support both human-readable and machine-readable (JSON) output when producing analysis or report output.
- SHOULD stay single-purpose.

**Runtime behavior**

How a skill behaves while running (work files, quality gate, clarifying questions, halting, generated content caps) is defined in [`_core-adr-policy-023`](023-skill-runtime-standards.md).

**Validation**

Use the [skills-ref](https://github.com/agentskills/agentskills/tree/main/skills-ref) CLI to validate before committing:

```
skills-ref validate .xdrs/[scope]/[type]/[subject]/skills/[skill-name]
```

## References

- [agentskills specification](https://agentskills.io/specification)
- [agentskills/agentskills repository](https://github.com/agentskills/agentskills)
- [skills-ref validation library](https://github.com/agentskills/agentskills/tree/main/skills-ref)
- [_core-adr-policy-001 - XDRS standards](001-xdrs-standards.md)
- [_core-adr-policy-004 - Article standards](004-article-standards.md)
- [_core-adr-policy-023 - Skill runtime standards](023-skill-runtime-standards.md)
- [_core-adr-policy-005 - Semantic versioning for XDRS packages](005-semantic-versioning-for-xdrs-packages.md)
- [_core-adr-policy-006 - Research standards](006-research-standards.md)
- [_core-adr-policy-025 - Skill dependencies](025-skill-dependencies.md)
