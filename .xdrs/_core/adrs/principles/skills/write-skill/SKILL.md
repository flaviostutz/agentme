---
name: write-skill
description: >
  Creates a new skill package following XDRS skill standards: determines type, scope, and subject;
  then writes a focused SKILL.md with correct frontmatter, phased instructions, examples, and edge cases.
  Activate this skill when the user asks to create, add, or write a new skill, agent skill, or SKILL.md file.
metadata:
  author: flaviostutz
  version: "1.9.0"
  updated: 2026-12-21
  deps-res: "../.assets/scope-placement.md, ../.assets/prerequisites-gate.md, ../.assets/scope-selection.md, ../.assets/meta-policy-compliance.md, ../.assets/lint-verification.md, ../../001-xdrs-standards.md, ../../003-skill-standards.md, ../../023-skill-runtime-standards.md, ../../025-skill-dependencies.md"
  deps-bin: "npx>=7"
---

## Overview

Guides the creation of a well-structured skill package by following `_core-adr-policy-003` skill standards and `_core-adr-policy-023` runtime standards, consulting `xdrs-core` for every core element definition, checking existing skills to avoid duplication, and producing a complete SKILL.md ready to activate in VS Code.

### Inputs

#### Required

- A description of the task the skill should perform

#### Optional

- None

### Outputs

#### Contents

- A complete SKILL.md file (<7000 words)

#### Changes

- A symlink under `.agents/skills/`

### Halt Conditions

- No writable scope can be found or inferred

### User Interaction

- A clarifying question when scope or type is ambiguous

### Runtime Requirements

- Write access to the target scope.

## Instructions

Keep every question and intermediate message <100 words and the final summary <150 words.

### Pre-flight

Check that these files exist, resolved from the real location of this SKILL.md (not through an `.agents/skills/` symlink): `../.assets/scope-placement.md`, `../.assets/prerequisites-gate.md`, `../.assets/scope-selection.md`, `../.assets/meta-policy-compliance.md`, `../.assets/lint-verification.md`, `../../001-xdrs-standards.md`, `../../003-skill-standards.md`, `../../023-skill-runtime-standards.md`, `../../025-skill-dependencies.md`. Check that these binaries are on the PATH with `command -v` (name only) and meet the minimum version, read with `<name> --version`: `npx>=7`. Install options when a binary is missing or too old: `npx` (ships with Node.js and npm: `brew install node`, `mise use -g node@lts`, or the installer at https://nodejs.org; upgrade an old one with `npm install -g npm@latest`). If any is missing, below its minimum, or its version cannot be determined, warn the user listing the items and that proceeding may not work properly (<60 words), show the install options of the failing binaries, and halt unless the user explicitly says to proceed anyway.

### Phase 0: Scope Placement and Prerequisites Gate — MUST complete before writing

1. Run the scope placement analysis from the shared module at [scope-placement.md](../.assets/scope-placement.md) to determine and confirm the target scope.
2. Once the scope is confirmed, run the prerequisites gate from the shared module at [prerequisites-gate.md](../.assets/prerequisites-gate.md). Substitute `[DOCUMENT TYPE]` with `skill`.

### Phase 1: Understand the Skill Goal

1. Read [003-skill-standards.md](../../003-skill-standards.md) and [023-skill-runtime-standards.md](../../023-skill-runtime-standards.md) in full to internalize the SKILL.md format, folder layout and runtime rules.
2. Read [001-xdrs-standards.md](../../001-xdrs-standards.md) in full before defining any core element for the skill package. Treat it as the canonical source for type, scope, subject, naming constraints, and folder placement rules.
3. Identify what the skill must do, the concrete outcome it should produce, and the exact conditions under which an agent should activate it. Do NOT proceed without a clear goal, outcome, and activation trigger.

### Phase 2: Select Type, Scope, and Subject

Consult `001-xdrs-standards` while making each choice in this phase. The summaries below are orientation only; when there is any ambiguity or edge case, the standard decides.

**Type** — choose one based on the skill's activity:
- **EDR skill**: engineering workflows, tool usage, coding procedures, implementation how-tos
- **ADR skill**: architectural evaluation, pattern compliance, technology selection guidance
- **BDR skill**: business process execution, operations procedures, policy-driven activities

Quick test:
- "How to implement or operate something?" → EDR
- "How to evaluate or decide on architecture?" → ADR
- "How to execute a business process or policy?" → BDR

**Scope** — confirmed in Phase 0. Follow the external-scope validation in [scope-selection.md](../.assets/scope-selection.md).

**Subject** — follow the subject selection guidance in [scope-selection.md](../.assets/scope-selection.md).

**Skill name** — a short, descriptive, lowercase kebab-case name (e.g. `code-review`), max 64 characters total. The directory name matches the `name` field exactly. Check `.xdrs/[scope]/[type]/[subject]/skills/` first to avoid colliding with an existing skill name.

### Phase 3: Research Existing Skills and Related Policies

1. List `.xdrs/[scope]/[type]/[subject]/skills/` for existing skills. If one already covers the goal, extend or reference it instead of creating a duplicate.
2. Read all Policies relevant to the skill's domain to collect rules and cross-references.
3. Evaluate Policy metadata before operationalizing those rules. All documents present in the collection are considered active. `valid-from:` determines the convergence date for adoption, `apply-to:` determines whether the decision fits the intended task context, and the decision text defines any remaining boundaries. Keep out-of-window or out-of-scope Policies as background only.
4. Decide whether the skill is merely guidance or is being referenced by a Policy as a mandatory procedure. Do not encode policy in the skill unless it comes from a referenced Policy.

### Phase 4: Write the SKILL.md

Use the mandatory agentskills format. Omit the optional `metadata.sync-date` unless the user explicitly asks for it for a specific sync purpose (`_core-adr-policy-024`):

```
---
name: [skill-name]
description: >
  [What the skill does AND exactly when an agent should activate it. Max 1024 chars.]
metadata:
  author: [author]
  version: "1.0.0"
  updated: [YYYY-MM-DD]
  deps-skills: "[optional, comma-separated relative paths, e.g. ../other-skill/SKILL.md]"
  deps-scripts: "[optional, e.g. ../other-skill/scripts/src/index.ts]"
  deps-res: "[optional, e.g. ../../003-skill-standards.md]"
  deps-bin: "[optional, bare command names with an optional minimum version, e.g. git, node>=18]"
---

## Overview

[1–3 sentence goal statement with the task objective, expected outcome, and relevant prerequisites or tools when they matter.]

### Inputs

#### Required

[Bare-minimum bullets needed to invoke the skill, or a single "None" bullet. Each <20 words.]

#### Optional

[Extra helpful-context bullets, or a single "None" bullet. Each <20 words.]

### Outputs

#### Contents

[End-objective files/chat text produced, or a single "None" bullet. Each <20 words. Append "(<N words)" or "(uncapped: <reason>)" to natural-language items not capped in a template or step, e.g. "Release notes (<300 words)". Code and structured data get no marker.]

#### Changes

[End-objective external system mutations, or a single "None" bullet. Each <20 words.]

### Halt Conditions

[This skill's specific stop-before-completing triggers, or a single "None" bullet. Each <20 words.]

### User Interaction

[Optional. Human-in-the-loop exchanges during execution: clarifying questions or approval gates, or a single "None" bullet. Each <20 words. Omit the whole section if none apply.]

### Runtime Requirements

[Optional. Tooling/network prerequisites as free-form bullets. Omit the whole section if none apply.]

## Instructions

[Blanket cap line, e.g. "Keep every question and intermediate message <100 words and the final summary <150 words."]

### Pre-flight
[Only when any deps-* key is set; otherwise omit. First step. Name every declared entry exactly as written in the metadata, check that files exist (resolved from the real SKILL.md location, not a symlink) and binaries are on the PATH (`command -v` on the name only) and meet any declared `>=` minimum version (read with `--version`), and, when `scripts/` or a `deps-scripts` target has a `package.json` with dependencies (list `npm` or `pnpm`, matching its lockfile, in `deps-bin` and name `<manager> install` to run when `node_modules` is missing) or a `pyproject.toml` (list `uv>=0.3` and name `uv sync` to run when `.venv` is missing, or state that `uvx` installs on demand), give for every binary the known install options as exact commands, each naming its tool (system package manager, version manager such as `mise`, vendor installer), mandatory when the install is not obvious, for example the package name differs from the command (`az` is installed as `azure-cli`) or it ships inside another package (`npx` comes with `node`), and on any miss, too-old or unreadable version or failed install warn the user (<60 words) that proceeding may not work properly, show the install options of the failing binaries, and halt unless the user explicitly says to proceed.]

### Phase 1: …
[Step-by-step agent instructions organized into named phases. Use imperative language and include verification or acceptance criteria at the end of the task or major phases. State "<N words" in each step that produces natural-language content not covered by the blanket line or a template.]

## Examples

[At least one concrete input/context → expected agent action pair. Include 2-3 example prompts a user could type to trigger the skill.]

## Edge Cases

[Situations where the skill must not activate or must behave differently.]

## Anti-Patterns

[At least 3 entries. Each with **Mistake:**/**Why it happens:**/**Instead:** structure, grounded in this specific skill's domain.]

## References

[Links to related Policies and skills.]
```

Declare runtime dependencies with the optional `deps-*` metadata keys following [`_core-adr-policy-025`](../../025-skill-dependencies.md), and omit the keys and the Pre-flight step when the skill has none. Links and citations in `SKILL.md` are authoring references; a resource the skill needs while running must be linked in the prose of `## Instructions` where it is used and listed in `deps-res`.

Rules:
- Use imperative language ("Read …", "Ask …", "Create …").
- The `description` field must state both *what* the skill does and *when* to activate it.
- Keep the skill task-oriented. It should have a clear starting trigger and a concrete ending result.
- Mention tools or prerequisites when they are required to complete the task reliably.
- Declare a "<N words" cap, or "(uncapped: <reason>)", exactly once for every natural-language content the skill generates, per **Generated content caps** in `_core-adr-policy-023`.
- Do not duplicate content from referenced Policies — link instead.
- If the skill creates files at runtime (outputs, intermediate files, ad-hoc scripts), restate in `## Instructions`, next to the steps writing them, the parts of **Work files** in `_core-adr-policy-023` it uses: `.tmp/[skill-name]/[run-name]/` (never files directly in `.tmp/[skill-name]/`), `.work/`, the OS temp dir for throwaway files, and the final `results-path:` line when a run folder is created. This restatement is the one exception to the no-duplication rule, so the skill runs standalone.
- Do not present the skill itself as policy; mandatory behavior must come from referenced Policies or other policy artifacts.
- When the skill depends on Policies, make the activation logic and instructions consistent with the Policy metadata so the skill does not operationalize inactive or out-of-scope decisions.
- For diagrams and non-Markdown assets, follow `_core-adr-policy-020`: prefer plain Markdown tables/lists first, then ASCII art for very simple cases, then Mermaid.js (sequence, state, activity, entity diagrams) for complex ones, then draw.io when Mermaid is insufficient — save as Editable Vector (File → Save As → Editable Vector) and store as `.svg` in the sibling `.assets/` folder.
- If `SKILL.md` genuinely needs local images or supporting files, store them in `.xdrs/[scope]/[type]/[subject]/skills/[skill-name]/.assets/` and link them using a same-folder relative path (e.g., `.assets/image.png`).
- Use relative paths for all links; never use absolute paths starting with `/`.
- No emojis. Lowercase filenames.

### Phase 5: Review the Draft

Before writing files, verify:

1. **Activation criteria**: Is it unambiguous when this skill loads vs. when it should not?
2. **Completeness**: Does every phase have actionable steps?
3. **Length**: Within the SKILL.md word cap? Trim verbose explanations. If SKILL.md or a `references/` file is at 90% of its hard cap or more (`_core-adr-policy-003`), split it now into a new `references/` file or skill instead of squeezing it under the cap in further rounds.
4. **Duplication**: Does this overlap an existing skill? If yes, revise.
5. **References**: Are all related XDRs and skills linked, including the cases where the skill operationalizes multiple XDRs?
6. **Anti-Patterns**: Does the skill include at least 3 genuine, domain-specific `## Anti-Patterns` entries (not generic filler)?
7. **Required sections**: Does `## Overview` contain nested `### Inputs` (Required/Optional bullets), `### Outputs` (Contents/Changes bullets), and `### Halt Conditions` listing this skill's specific stop triggers — each bullet under 20 words or a single "None"?
8. **Meta-policy compliance**: Run the shared module at [meta-policy-compliance.md](../.assets/meta-policy-compliance.md). Substitute `[DOCUMENT]` with `skill`.
9. **Output caps**: Does every natural-language content the skill generates (files, messages, questions, summaries, external posts) have exactly one "<N words" cap or "(uncapped: <reason>)" marker, with code and structured data unmarked?
10. **Work files**: If the skill creates files at runtime, do its Instructions restate the run folder, `.work/`, OS temp dir and `results-path:` rules from `_core-adr-policy-023`, or an explicit alternative location?
11. **Dependencies**: Are runtime needs declared in `deps-*` (existing relative paths, bare binary names with an optional `>=` minimum version, each linked in `## Instructions` where applicable), do script packages with dependencies add their package manager (`npm`/`pnpm`, `uv>=0.3`) to `deps-bin` and the install command to Pre-flight, does Pre-flight give the known install options (exact commands per tool) for every binary, explicitly when the install is not obvious, is Pre-flight the first step only when a key is set and does it name every entry, and are authoring-only references kept out of `deps-res`?

If any check fails, revise before continuing.

### Phase 6: Write Files

1. Create the skill file at `.xdrs/[scope]/[type]/[subject]/skills/[skill-name]/SKILL.md`.
2. Create a symlink at `.agents/skills/[skill-name]` so VS Code picks it up immediately:
   ```
   mkdir -p .agents/skills
   ln -s ../../.xdrs/[scope]/[type]/[subject]/skills/[skill-name] .agents/skills/[skill-name]
   ```
3. Evaluate whether the scope index at `.xdrs/[scope]/index.md` should be updated to reflect the new skill. If the scope index does not exist, create it following article standards and the scope index rules in `_core-adr-policy-001`.

### Phase 7: Verify with Lint

Follow the lint verification steps in [lint-verification.md](../.assets/lint-verification.md).

### Constraints

- MUST follow the agentskills SKILL.md format from `003-skill-standards` exactly.
- MUST consult `001-xdrs-standards` as the canonical source for every core element definition, especially type, scope, subject, naming, and placement.
- MUST NOT create a skill that duplicates an existing one — extend or reference it instead.
- MUST keep scope `_local` unless the user explicitly states otherwise.
- MUST NOT create documents in external scopes (scopes tagged `read-only` in the root `index.md`, see `_core-adr-policy-022.14-read-only-tag`).
- MUST include a References section linking to `003-skill-standards`.
- MUST include nested `### Inputs`, `### Outputs`, and `### Halt Conditions` subsections inside `## Overview` with skill-specific content.

## Examples

**Input**: "Create a skill to help debug CI pipelines"
- Type: EDR (engineering workflow)
- Scope: `_local`
- Subject: `platform`
- Output: `.xdrs/_local/edrs/platform/skills/debug-ci-pipeline/SKILL.md`

**Input**: "Create a skill to review API designs"
- Type: ADR (architectural evaluation)
- Scope: `_local`
- Subject: `application`
- Output: `.xdrs/_local/adrs/application/skills/review-api-design/SKILL.md`

**Input**: "Add a skill for our onboarding checklist"
- Asks a clarifying question if scope or type is ambiguous, then drafts the skill package.

## Edge Cases

- If the user's goal is already covered by an existing skill, inform the user and offer to extend it instead of creating a new one.
- If scope is ambiguous, default to `_local` and note the assumption.
- If the goal spans multiple types (e.g., both EDR and ADR), favor the type that best matches the primary activity.

## Anti-Patterns

- **Mistake:** Omitting the `metadata.author`/`metadata.version`/`metadata.updated` fields, or using a partial version like `1.0` instead of full semantic versioning.
  **Why it happens:** These feel like optional bookkeeping details rather than required fields.
  **Instead:** `author`, `version` (full `MAJOR.MINOR.PATCH`), and `updated` (ISO date) are all required per `_core-adr-policy-003`.

- **Mistake:** Writing a boilerplate `## Anti-Patterns` section that restates the Edge Cases content instead of describing real authoring mistakes.
  **Why it happens:** Anti-Patterns and Edge Cases both describe "things that can go wrong", which invites duplication.
  **Instead:** Edge Cases describe when the skill should behave differently; Anti-Patterns describe mistakes an agent following the skill is likely to make and how to avoid them.

- **Mistake:** Creating a new skill that duplicates an existing one instead of extending it, because the existing skill wasn't searched for first.
  **Why it happens:** Writing fresh instructions feels faster than reading and understanding an existing skill.
  **Instead:** Always list `.xdrs/[scope]/[type]/[subject]/skills/` first (Phase 3) and extend or reference an existing skill when one already covers the goal.

## References

- [_core-adr-policy-003 - Skill standards](../../003-skill-standards.md)
- [_core-adr-policy-023 - Skill runtime standards](../../023-skill-runtime-standards.md)
- [_core-adr-policy-001 - XDRS standards](../../001-xdrs-standards.md)
- [_core-adr-policy-025 - Skill dependencies](../../025-skill-dependencies.md)
- [write-policy skill](../write-policy/SKILL.md)
