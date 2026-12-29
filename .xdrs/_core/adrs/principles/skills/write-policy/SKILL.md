---
name: write-policy
description: >
  Creates a new Policy interactively: selects type, scope, subject, and writes a focused, conflict-checked policy document.
  Activate this skill when the user asks to create, add, or write a new Policy (ADR, BDR, or EDR).
metadata:
  author: flaviostutz
  version: "1.7.0"
  updated: 2026-12-21
  deps-res: "../.assets/scope-placement.md, ../.assets/prerequisites-gate.md, ../.assets/scope-selection.md, ../.assets/meta-policy-compliance.md, ../.assets/lint-verification.md, ../../001-xdrs-standards.md, ../../002-policy-standards.md, ../../008-policy-structured-standards.md, ../../017-policy-numbering-ranges.md"
  deps-bin: "npx>=7"
---

## Overview

Guides the creation of a well-structured Policy by following the standards in `_core-adr-policy-001`, consulting `policy-standards` for every core element definition, researching existing policies for conflicts, checking redundancy across related artifacts, and iterating until the document is concise, decision-focused, and clear about when the decision should be used.

### Inputs

#### Required

- A decision topic to document.

#### Optional

- Preferred Policy type, if already known.

### Outputs

#### Contents

- A new Policy file (<1300 words; complex <2600).

#### Changes

- Index entries added in the relevant scope.

### Halt Conditions

- Decision conflicts with an existing Policy, unresolved.

### User Interaction

- Clarifying questions when the decision topic is ambiguous.

## Instructions

Keep every question and intermediate message <100 words and the final summary <150 words.

### Pre-flight

Check that these files exist, resolved from the real location of this SKILL.md (not through an `.agents/skills/` symlink): `../.assets/scope-placement.md`, `../.assets/prerequisites-gate.md`, `../.assets/scope-selection.md`, `../.assets/meta-policy-compliance.md`, `../.assets/lint-verification.md`, `../../001-xdrs-standards.md`, `../../002-policy-standards.md`, `../../008-policy-structured-standards.md`, `../../017-policy-numbering-ranges.md`. Check that these binaries are on the PATH with `command -v` (name only) and meet the minimum version, read with `<name> --version`: `npx>=7`. Install options when a binary is missing or too old: `npx` (ships with Node.js and npm: `brew install node`, `mise use -g node@lts`, or the installer at https://nodejs.org; upgrade an old one with `npm install -g npm@latest`). If any is missing, below its minimum, or its version cannot be determined, warn the user listing the items and that proceeding may not work properly (<60 words), show the install options of the failing binaries, and halt unless the user explicitly says to proceed anyway.

### Phase 0: Scope Placement and Prerequisites Gate — MUST complete before writing

1. Run the scope placement analysis from the shared module at [scope-placement.md](../.assets/scope-placement.md) to determine and confirm the target scope.
2. Once the scope is confirmed, run the prerequisites gate from the shared module at [prerequisites-gate.md](../.assets/prerequisites-gate.md). Substitute `[DOCUMENT TYPE]` with `policy`.

### Phase 1: Understand the Decision

1. Read the XDRS root `index.md` (default: `.xdrs/index.md`) to discover all active scopes and their canonical indexes. Skip scopes tagged `disabled`; scopes tagged `extends-only` apply only through an extending scope (see `_core-adr-policy-022.08-agent-resolution`).
2. Read [001-xdrs-standards.md](../../001-xdrs-standards.md) in full to internalize structure rules, mandatory language, and the XDRS framework elements.
3. Read [002-policy-standards.md](../../002-policy-standards.md) in full to internalize the Policy template and document writing rules.
4. Treat `001-xdrs-standards` as the canonical source for all core XDRS element definitions (type, scope, subject, numbering, placement). Treat `002-policy-standards` as the canonical source for how to write and structure the document itself.
5. Ask the user (or infer from context) the topic of the decision. Do NOT proceed to Phase 2 without a clear topic.
   - Ask one focused clarifying question at a time. Wait for the answer before asking the next question.
   - Each answer may reveal new ambiguities; ask follow-up questions as needed until the topic, intent, and scope are unambiguous.
   - Stop asking and proceed only when the decision topic is fully understood.

### Phase 2: Select Type, Scope, and Subject

Consult `001-xdrs-standards` while making each choice in this phase. The summaries below are orientation only; when any detail matters, the standard decides.

**Type** — choose exactly one based on the nature of the decision:
- **BDR**: business process, product policy, strategic rule, operational procedure
- **ADR**: system context, integration pattern, overarching architectural choice
- **EDR**: specific tool/library, coding practice, testing strategy, project structure

**Scope** — confirmed in Phase 0. Follow the external-scope validation and subject selection guidance in [scope-selection.md](../.assets/scope-selection.md).

When type, scope, or subject cannot be confidently inferred, ask the user a clarifying question before proceeding. Ask one question at a time and wait for the answer; follow up if the response introduces new ambiguity.

**Policy ID** — format: `[scope]-[type]-[next available number]`
- Read `_core-adr-policy-017` ([017-policy-numbering-ranges.md](../../017-policy-numbering-ranges.md)) to identify the 100-number block reserved for the chosen subject (e.g. `principles` → 001–100, `application` → 101–200).
- Scan `.xdrs/[scope]/[type]/[subject]/` for all existing numbers within that block and use the lowest number in the block that has not yet been assigned.
- Use the overflow range (901–999) only when all 100 slots in the subject's block are exhausted, taking the next available number there.
- Never reuse numbers from deleted Policies.

### Phase 3: Choose the Title

Choose a title that clearly states the question this Policy answers, not the answer itself. The title should let a reader know at a glance what decision scope this record covers.

- Good: "Package manager for Node.js projects", "Phone marketing procedures", "Integration patterns for systems connectivity"
- Avoid: "Use pnpm", "We chose pnpm", or overly vague titles like "Tooling decisions"

### Phase 4: Research Related Policies

1. Read all existing Policies relevant to the topic across all active scopes listed in the Policy root `index.md` (not tagged `disabled` or `extends-only`). **Additionally**, if the target scope declares an `extends:` field in its `index.md`, resolve its full `extends:` chain depth-first (see `_core-adr-policy-010` rule 33) and treat all policy documents from those extended scopes as if they were authored in the target scope — they MUST be included in the research and conflict check just like policies written directly in the scope.
2. Evaluate Policy metadata before treating any decision as a current constraint. All documents present in the collection are considered active. `valid-from:` determines the convergence date for adoption, `apply-to:` determines whether it fits the current topic, and the decision text defines any remaining boundaries. Treat out-of-window or out-of-scope Policies as background only when assessing overlaps and conflicts.
3. Identify decisions that already address the topic (full or partial overlap).
4. Note decisions that might conflict with the intended outcome.
5. Read related `researches/` documents when they exist, especially if they contain constraints, findings, or option tradeoffs that should influence the decision.
6. Collect Policy IDs and file paths for cross-references.

### Phase 5: Check Redundancy Across Related Artifacts

1. Review the related Policies, research documents, skills, articles, and guides connected to the same decision thread.
2. Identify content that is repeated across those files, especially decision statements, applicability boundaries, mandatory rules, and rationale.
3. Prioritize the final decision, core boundaries, and short key instructions in the Policy itself.
4. When another document already explains details well, link to it instead of re-explaining the same content in full.
5. Copy only short instructions or key excerpts when they materially help a reader apply the decision without leaving the Policy.
6. Avoid repeating the same decision text across multiple related documents whenever a link or short reference is enough.

### Phase 6: Write the First Draft

Use the mandatory template from `002-policy-standards`. Omit the optional `sync-date` field unless the user explicitly asks for it for a specific sync purpose (`_core-adr-policy-024`); never add it to Policies of `compiled` scopes:

**Check if the decision requires a structured set of rules:**
If the decision defines strong rules or policies that must be stated explicitly, or if other documents, skills, or agents have a clear need to reference individual rules, you MUST apply the structured rule format from `_core-adr-policy-008-policy-structured-standards`. This means:
  - Place each rule as a numbered heading block inside `### Details`.
  - Use the format:
    #### [NN]-[short-descriptive-title-in-kebab-case]
    [Rule body with mandatory/advisory language.]
  - Ensure each rule is uniquely numbered (two digits, zero-padded) and never reuse numbers if a rule is removed.
  - Other documents must cite rules using the canonical dot-notation: `[policy-name].[NN-short-descriptive-title-in-kebab-case]`.

**Example of a structured set of rules:**

```markdown
### Details

#### 01-data-must-be-encrypted-at-rest
All user data must be encrypted at rest using AES-256 or stronger algorithms.

#### 02-access-logs-must-be-retained
Access logs must be retained for at least 90 days and reviewed monthly for suspicious activity.

#### 03-external-integrations-should-be-reviewed
All external integrations should be reviewed annually for compliance with current security standards.
```

Refer to [`_core-adr-policy-008-policy-structured-standards`](../../008-policy-structured-standards.md) for full requirements and citation syntax.

```
---
name: [scope]-[type]-[number]-[short-title]
description: [What this decision is about and when to use it]
apply-to: [Required. Contexts this decision applies to, <40 words. Use "All scopes" when broadly applicable.]
valid-from: [Required. ISO date YYYY-MM-DD. Defaults to today's date when not specified by the user.]
---

# [scope]-[type]-[number]: [Short Title]

## Context and Problem Statement
[background, who is impacted, and the explicit question being answered - <40 words]

## Decision Outcome

**[Chosen Option Title]**
[One sentence: what is the decision - <30 words]

### Details
[Rules, applicability boundaries, concise examples, and optional do/don't guidance — <1300 words]

## Related Researches (only if a backing Research exists; one list item per Research: link + summary <20 words)

## Conflicts (mandatory if conflicts found in Phase 3)

## References (optional)
```

Mandatory rules to apply while drafting:
- Check the body word count while drafting. When the draft reaches 90% of the hard cap defined in `_core-adr-policy-002`, split it before adding more content instead of trimming in rounds: rules of another concern go to a new linked Policy, procedures and templates to a Skill or guide.
- Always include frontmatter `apply-to:`. Use `All scopes` when the decision applies broadly, or a more specific description when the decision is narrowly scoped.
- Always include frontmatter `valid-from:`. Use today's date in `YYYY-MM-DD` format when the user does not specify a date.
- Use `valid-from:` only with `YYYY-MM-DD` ISO format.
- When frontmatter metadata is present, write it so a reader can decide whether the Policy should be used for the current case without guessing. `valid-from:` sets a convergence date for adoption, `apply-to:` narrows the contexts where the decision applies, and the decision text defines any remaining boundaries.
- Use mandatory language ("must", "always", "never") only for hard requirements; use advisory language ("should", "recommended") for guidance.
- Do not duplicate content already in referenced Policies — link instead.
- Keep the decision itself authoritative in the Policy. Supporting artifacts may elaborate, but they should not restate the full decision when a short reference is enough.
- Make clear when the decision applies and any important exception boundaries.
- Keep exploratory option analysis in a related Research document; never add a `## Considered Options` section. State options that must not be used as ordinary rules in the Policy.
- For diagrams and non-Markdown assets, follow `_core-adr-policy-020`: prefer plain Markdown tables/lists first, then ASCII art for very simple cases, then Mermaid.js (sequence, state, activity, entity diagrams) for complex ones, then draw.io when Mermaid is insufficient — save as Editable Vector (File → Save As → Editable Vector) and store as `.svg` in the sibling `.assets/` folder.
- If the Policy genuinely needs local images or supporting files, store them in `.xdrs/[scope]/[type]/[subject]/.assets/` and link them using a same-folder relative path (e.g., `.assets/image.png`).
- Use relative paths for all links; never use absolute paths starting with `/`.
- No emojis. Lowercase filenames.

### Phase 7: Review the Draft

Check every item before finalizing:

1. **Length**: Is it within the Policy file cap and every template section cap? Trim verbose explanations. Move detailed skills to a separate file and link. If it is at 90% of the hard cap or more (`_core-adr-policy-002`), split it now rather than squeezing it under the cap in further rounds.
2. **Frontmatter**: Are `apply-to:` and `valid-from:` both present? `apply-to:` must describe the applicable context (use `All scopes` when broadly applicable). `valid-from:` must be set (use today's date if the user did not specify one).
3. **Normative language**: Does every normative requirement in the Details and Decision Outcome sections use uppercase BCP 14 keywords per `_core-adr-policy-001`? Replace any lowercase `must`/`should`/`may` that express requirements, prohibitions, or permissions with MUST/MUST NOT, SHOULD/SHOULD NOT, or MAY/OPTIONAL respectively. Lowercase forms are only acceptable in Context sections, question statements, or when used with their ordinary English meaning.
4. **Originality**: Does every sentence add value that cannot be found in a generic web search? Remove obvious advice. Keep only the project-specific decision.
5. **Clarity**: Is the chosen option unambiguous? Is the "why" clear in one reading?
6. **Redundancy**: Is the Policy the primary source for the decision itself, with related documents linked instead of duplicated wherever possible?
7. **Conflicts section**: Is it present and filled if Phase 3 found any conflicts?
8. **Index entries**: Will the new Policy be added to `[scope]/[type]/index.md` and the Policy root `index.md`?
9. **Meta-policy compliance**: Run the shared module at [meta-policy-compliance.md](../.assets/meta-policy-compliance.md). Substitute `[DOCUMENT]` with `policy`.

If any check fails, revise and re-run this phase before proceeding.

### Phase 8: Write Files

1. Create the Policy file at `[xdrs-root]/[scope]/[type]/[subject]/[number]-[short-title].md` (default root: `.xdrs/`).
2. Add an entry to `[xdrs-root]/[scope]/[type]/index.md` (create the file if it does not exist); keep its description <15 words.
3. Add or verify the scope entry in the Policy root `index.md` (exactly one link per scope; when the scope index declares `extends-only: true`, append the tag `` `extends-only` `` right after the link and make sure the legend line is present, see `_core-adr-policy-022`).
4. If significant research was produced or already exists, link it from the Policy `## Related Researches` section with a summary under 20 words.
5. If concise rules, examples, or do/don't bullets help readers apply the decision correctly, add them inside `### Details` without turning the Policy into a long procedure.
6. Evaluate whether the scope index at `[xdrs-root]/[scope]/index.md` should be updated to reflect the new content. If the scope index does not exist, create it following article standards and the scope index rules in `_core-adr-policy-001`.

### Phase 9: Verify Package structure with Lint

Follow the lint verification steps in [lint-verification.md](../.assets/lint-verification.md).

### Constraints

- MUST follow the Policy template from `002-policy-standards` exactly.
- MUST consult `001-xdrs-standards` as the canonical source for element definitions (type, scope, subject, ID, numbering, naming, placement) and `002-policy-standards` for document writing rules and template.
- MUST NOT add personal opinions or general best-practice content not tied to a decision.
- MUST NOT create a Policy that duplicates a decision already captured in another Policy — extend or reference instead.
- MUST prefer links and short references over repeating the same decision content across related documents.
- MUST keep scope `_local` unless the user explicitly states otherwise.
- MUST NOT create documents in external scopes (scopes tagged `read-only` in the root `index.md`, see `_core-adr-policy-022.14-read-only-tag`).

## Anti-Patterns

- **Mistake:** Creating a new Policy that duplicates a decision already captured elsewhere instead of extending or linking it.
  **Why it happens:** Writing a fresh Policy feels faster than researching existing ones in Phase 4.
  **Instead:** Always research related Policies first; extend or reference an existing decision rather than duplicating it.

- **Mistake:** Using lowercase "must"/"should" for normative requirements instead of uppercase BCP 14 keywords.
  **Why it happens:** Natural writing style favors lowercase, and the distinction feels pedantic.
  **Instead:** Use uppercase MUST/SHOULD/MAY for every normative statement in Details and Decision Outcome; verify in Phase 7.

- **Mistake:** Skipping the Phase 0 prerequisites gate for a scope that "obviously" has no follows/extends chain.
  **Why it happens:** The gate feels unnecessary when the scope looks simple.
  **Instead:** Always run the prerequisites gate before writing; a missing governance layer produces an unreliable Policy.

## References

- [_core-adr-policy-001 - XDRS standards](../../001-xdrs-standards.md)
- [_core-adr-policy-002 - Policy standards](../../002-policy-standards.md)
- [_core-adr-policy-003 - Skill standards](../../003-skill-standards.md)
