---
name: write-article
description: >
   Creates a new article document following XDRS article standards: selects scope, type, subject, and number; then writes a focused synthetic text that combines and links multiple Policies, Research documents, and Skills around a topic. Activate this skill when the user asks to create, add, or write a new article, guide, or overview document within an XDRS project.
metadata:
  author: flaviostutz
  version: "1.6.0"
  updated: 2026-12-21
  deps-res: "../.assets/scope-placement.md, ../.assets/prerequisites-gate.md, ../.assets/scope-selection.md, ../.assets/meta-policy-compliance.md, ../.assets/lint-verification.md, ../../001-xdrs-standards.md, ../../004-article-standards.md"
  deps-bin: "npx>=7"
---

## Overview

Guides the creation of a well-structured article by following `_core-adr-policy-004`, consulting `policy-standards` for every core element definition, researching the Policies, Research documents, and Skills to synthesize, and producing a concise document that serves as a navigable view without duplicating decision content.

### Inputs

#### Required

- A topic for the article.

#### Optional

- Target audience, scope, or XDRS elements to synthesize.

### Outputs

#### Contents

- A new article file.

#### Changes

- Index entry and back-references in synthesized documents.

### Halt Conditions

- No relevant Policies, Research, or Skills exist to synthesize.

### User Interaction

- Clarification of target audience when unspecified.

## Instructions

Keep every question and intermediate message <100 words and the final summary <150 words.

### Pre-flight

Check that these files exist, resolved from the real location of this SKILL.md (not through an `.agents/skills/` symlink): `../.assets/scope-placement.md`, `../.assets/prerequisites-gate.md`, `../.assets/scope-selection.md`, `../.assets/meta-policy-compliance.md`, `../.assets/lint-verification.md`, `../../001-xdrs-standards.md`, `../../004-article-standards.md`. Check that these binaries are on the PATH with `command -v` (name only) and meet the minimum version, read with `<name> --version`: `npx>=7`. Install options when a binary is missing or too old: `npx` (ships with Node.js and npm: `brew install node`, `mise use -g node@lts`, or the installer at https://nodejs.org; upgrade an old one with `npm install -g npm@latest`). If any is missing, below its minimum, or its version cannot be determined, warn the user listing the items and that proceeding may not work properly (<60 words), show the install options of the failing binaries, and halt unless the user explicitly says to proceed anyway.

### Phase 0: Clarify Intent

Before reading any standards, ask the user clarifying questions to gather the information needed to proceed. Use the `vscode_askQuestions` tool with all questions in a single call.

Mandatory questions (ask only if not already provided by the user):
- **Topic**: What is the article about? (skip if the user already stated it)
- **Audience**: Who is the intended reader? (e.g., new developers, product managers, external contributors) MUST always be asked explicitly; never infer from context.
- **Scope**: Which XDRS scope should contain the article? (default is `_local`; confirm or ask only if context is ambiguous)

Optional questions (ask only when genuinely unclear):
- **Type**: Should the article primarily synthesize ADRs, BDRs, or EDRs? Ask only when the topic spans multiple types.
- **Existing XDRS elements**: Are there specific Policies or Skills you want the article to reference or synthesize?

**Scope placement** — once the scope is known from the answers above, run the scope placement analysis from the shared module at [scope-placement.md](../.assets/scope-placement.md) to confirm it is the right placement for this content.

**Prerequisites gate** — once scope is confirmed, run the prerequisites gate from the shared module at [prerequisites-gate.md](../.assets/prerequisites-gate.md). Substitute `[DOCUMENT TYPE]` with `article`.

Do NOT proceed to Phase 1 until you have at minimum a clear **topic** and **audience**.

### Phase 1: Understand the Article Goal

1. Read [004-article-standards.md](../../004-article-standards.md) in full to internalize the template,
   placement rules, numbering rules, and the constraint that articles are views, not decisions.
2. Read [001-xdrs-standards.md](../../001-xdrs-standards.md) in full before defining the article's core elements. Treat it as the canonical source for how to choose and write type, scope, subject, numbering, naming, and folder placement.
3. Confirm the topic and intended audience gathered in Phase 0. Do NOT proceed without a clear
   topic.

### Phase 2: Select Scope, Type, and Subject

Consult `001-xdrs-standards` while making each choice in this phase. The summaries below are orientation only; when any detail is unclear, the standard decides.

**Scope** — confirmed in Phase 0. Follow the external-scope validation in [scope-selection.md](../.assets/scope-selection.md).

**Type** — match the type of the XDRS elements the article primarily synthesizes (`adrs`, `bdrs`, or `edrs`).
If the topic spans multiple types, use `adrs`. Use the same rules as `write-policy` Phase 2:
- **BDR**: business process, product policy, strategic rule, operational procedure
- **ADR**: system context, integration pattern, overarching architectural choice
- **EDR**: specific tool/library, coding practice, testing strategy, project structure, pipelines

**Subject** — pick the subject that best matches the article's topic (required list per type is in `_core-adr-policy-001`).
If the article spans more than one subject, place it in `principles`.

### Phase 3: Assign a Number and Name

1. List `.xdrs/[scope]/[type]/[subject]/articles/` (create the folder if it does not exist).
2. Find the highest existing article number in that namespace and increment by 1. Never reuse numbers.
3. Choose a short lowercase kebab-case title that describes the topic clearly.
   - Good: `onboarding-guide`, `checkout-flow-overview`, `api-design-principles`
   - Avoid: `summary`, `notes`, `misc`

### Phase 4: Research Policies and Skills to Synthesize

1. Read all Policies, Research documents, and Skills relevant to the article topic across all scopes listed in the Policy root `index.md`, honouring activation tags (skip `disabled` scopes; use `extends-only` scope policies only through an extending scope, see `_core-adr-policy-022.08-agent-resolution`).
2. Evaluate Policy metadata before synthesizing guidance. All documents present in the collection are considered active. Use `valid-from:` to determine the convergence date for adoption, `apply-to:` to determine whether the decision fits the audience or context being discussed, and the decision text itself for any remaining applicability boundaries.
3. Identify the key points a reader needs to understand the topic end-to-end.
4. Collect Policy IDs and file paths for cross-references. Never copy decision text verbatim; link to it.

### Phase 5: Write the Article

Use the mandatory template from `004-article-standards`. Omit the optional `sync-date` frontmatter unless the user explicitly asks for it for a specific sync purpose (`_core-adr-policy-024`):

```
# [scope]-[type]-article-[number]: [Short Title]

## Overview

[Brief description of what this article covers and its intended audience. <40 words.]

## Content

[Synthetic text combining and explaining the topic. Use links to Policies, Research documents, and Skills
when referencing information from those documents. <1950 words total.]

## References

- [Policy id or Skill name](relative/path/to/file.md) - Brief description of relevance (<15 words)
```

Rules to apply while drafting:

- **Write for humans first.** Use clear copywriting style, natural storytelling flow, and logical clustering of related information. Each paragraph should guide the reader forward — avoid repeating information already stated.
- Write for the stated audience; avoid jargon unexplained elsewhere.
- Every factual claim must link back to the authoritative Policy or Skill.
- If the article advises readers what to do, clearly separate active/applicable Policies from background, historical, or out-of-scope ones.
- Never reproduce decision text verbatim; summarize and link.
- For diagrams and non-Markdown assets, follow `_core-adr-policy-020`: prefer plain Markdown tables/lists first, then ASCII art for very simple cases, then Mermaid.js (sequence, state, activity, entity diagrams) for complex ones, then draw.io when Mermaid is insufficient — save as Editable Vector (File → Save As → Editable Vector) and store as `.svg` in the sibling `.assets/` folder.
- If the article genuinely needs local images or supporting files, store them in `.xdrs/[scope]/[type]/[subject]/articles/.assets/` and link them using a same-folder relative path (e.g., `.assets/image.png`).
- Use relative paths for all links; never use absolute paths starting with `/`.
- When content would exceed the Content cap, break it into separate chapter articles rather than expanding a single file. When editing an article already at 90% of the hard cap (`_core-adr-policy-004`), split it into a new article of the series before adding content.
- Use lowercase file names. Never use emojis.
- If a conflict exists between the article and a Policy, note it and defer to the Policy.

### Phase 6: Place and Register

1. Save the file at `.xdrs/[scope]/[type]/[subject]/articles/[number]-[short-title].md`.
2. Add a link to the article in the canonical index for that scope+type (`.xdrs/[scope]/[type]/index.md`), with a description <15 words.
3. Add back-references (<15 words each) in the Policies, Research documents, and Skills that the article synthesizes, under their `## References`
   section.
4. Evaluate whether the scope index at `.xdrs/[scope]/index.md` should be updated to reflect the new article. If the scope index does not exist, create it following article standards and the scope index rules in `_core-adr-policy-001`.
5. **Meta-policy compliance**: Run the shared module at [meta-policy-compliance.md](../.assets/meta-policy-compliance.md). Substitute `[DOCUMENT]` with `article`.

### Phase 7: Verify with Lint

Follow the lint verification steps in [lint-verification.md](../.assets/lint-verification.md).

## Examples

**Input:** "Write an article about how skills work in this project."

**Expected actions:**
1. Read `004-article-standards.md`.
2. Topic: how skills work. Audience: developers new to the project.
3. Scope: `_local`, type: `adrs`, subject: `principles`.
4. Scan `.xdrs/_local/adrs/principles/articles/` — no articles exist → number is `001`.
5. Research `_core-adr-policy-003`, `_core-adr-policy-006`, and the existing skill SKILL.md files.
6. Write `.xdrs/_local/adrs/principles/articles/001-skills-overview.md` following the template, linking
   to `_core-adr-policy-003` and the individual skill files.
7. Update `.xdrs/_local/adrs/index.md` with a link to the new article.
8. Add a reference to the article in `_core-adr-policy-003` under `## References`.

## Edge Cases

- **Article vs. Policy confusion** — if the user asks for a document that makes a decision, write a Policy
  (use the `write-policy` skill), not an article.
- **Cross-subject topic** — place the article in `principles`, not in any single subject folder.
- **No existing articles folder** — create it; it is optional in the folder layout.
- **Conflicting information found** — note the conflict in the article and always defer to the Policy.
- **Article would exceed the Content cap** — split the content into separate chapter articles (e.g., `001-topic-overview.md`, `002-topic-deep-dive.md`) so each can be read and understood independently. Move detailed content to a Research, Skill, or Policy and link back.
- **Article is part of a series** — add the series position line immediately after the heading (e.g., `_This is article 2/4 of the "Engineering Practices" series. | Previous: ... | Next: ..._`) and link to the adjacent articles. When creating a new article that splits an existing one, update the neighbouring articles to reflect the new total and add or correct their navigation links.

## Constraints

- MUST consult `001-xdrs-standards` as the canonical source for every core element definition, especially type, scope, subject, numbering, naming, and placement.
- MUST follow the article template and placement rules from `004-article-standards`.
- MUST keep scope `_local` unless the user explicitly states otherwise.
- MUST NOT create documents in external scopes (scopes tagged `read-only` in the root `index.md`, see `_core-adr-policy-022.14-read-only-tag`).
- MUST defer to active and applicable Policies when article synthesis conflicts with them.

## Anti-Patterns

- **Mistake:** Reproducing decision text verbatim from a Policy instead of summarizing and linking to it.
  **Why it happens:** Copying feels safer/more accurate than paraphrasing.
  **Instead:** Articles are views, not decisions; summarize and link back to the authoritative Policy.

- **Mistake:** Writing an article that spans multiple unrelated subjects without splitting it into chapters.
  **Why it happens:** A broad topic feels easier to cover in one long document.
  **Instead:** Once content approaches the Content cap or covers distinct sub-topics, split into separate chapter articles per Phase 5/Edge Cases guidance.

- **Mistake:** Skipping Phase 0 clarifying questions (topic/audience/scope) because the request seems clear.
  **Why it happens:** The request looks self-explanatory, so asking feels like unnecessary friction.
  **Instead:** Always ask the mandatory Phase 0 questions in a single batch before reading standards; audience in particular is easy to assume wrongly.

## References

- [_core-adr-policy-004 - Article standards](../../004-article-standards.md)
- [_core-adr-policy-006 - Research standards](../../006-research-standards.md)
- [_core-adr-policy-001 - XDRS standards](../../001-xdrs-standards.md)
