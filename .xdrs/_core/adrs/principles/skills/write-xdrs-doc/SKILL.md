---
name: write-xdrs-doc
description: >
  Use when writing documents such as decisions, policies, skills, procedures, research, initiatives, articles, or presentations.
  Activate this skill when the user asks to create or write any XDRS element.
metadata:
  author: flaviostutz
  version: "1.6.0"
  updated: 2026-12-21
  deps-skills: "../write-policy/SKILL.md, ../write-skill/SKILL.md, ../write-article/SKILL.md, ../write-research/SKILL.md, ../write-initiative/SKILL.md, ../write-presentation/SKILL.md"
  deps-res: "../.assets/prerequisites-gate.md, ../../016-policy-subjects.md, ../../017-policy-numbering-ranges.md"
  deps-bin: "npx>=7"
---

## Overview

Routes the request to the appropriate XDRS authoring skill based on the type of document the user wants to create. Reads the target skill at runtime and follows its instructions in full.

### Inputs

#### Required

- A free-form request to write a document.

#### Optional

- None.

### Outputs

#### Contents

- The delegated skill's fully written file.

#### Changes

- Whatever changes the delegated skill makes.

### Halt Conditions

- No document type identifiable even after clarification.

### User Interaction

- A single disambiguation question when type is unclear.

### Runtime Requirements

- Same as the delegated skill's, if any.

## Instructions

Keep every question and intermediate message <100 words and the final summary <150 words.

### Pre-flight

Check that these files exist, resolved from the real location of this SKILL.md (not through an `.agents/skills/` symlink): `../write-policy/SKILL.md`, `../write-skill/SKILL.md`, `../write-article/SKILL.md`, `../write-research/SKILL.md`, `../write-initiative/SKILL.md`, `../write-presentation/SKILL.md`, `../.assets/prerequisites-gate.md`, `../../016-policy-subjects.md`, `../../017-policy-numbering-ranges.md`. Check that these binaries are on the PATH with `command -v` (name only) and meet the minimum version, read with `<name> --version`: `npx>=7`. Install options when a binary is missing or too old: `npx` (ships with Node.js and npm: `brew install node`, `mise use -g node@lts`, or the installer at https://nodejs.org; upgrade an old one with `npm install -g npm@latest`). If any is missing, below its minimum, or its version cannot be determined, warn the user listing the items and that proceeding may not work properly (<60 words), show the install options of the failing binaries, and halt unless the user explicitly says to proceed anyway.

### Phase 1: Infer Document Type

1. Infer the target document type from the user's request and context using the mapping below. Do not ask the user unless the type is genuinely ambiguous after reading the request.
   - **Policy** (ADR/BDR/EDR) — user wants to record a decision, rule, standard, guideline, or architectural/business/engineering policy
   - **Skill** — user wants to create an agent skill, SKILL.md, or reusable workflow instruction
   - **Research** — user wants to produce a study, investigation, evidence-based analysis, or IMRAD-style document
   - **Initiative** — user wants to create an execution plan, project plan, roadmap, or milestone document
   - **Article** — user wants to create a guide, overview, or synthetic document that combines multiple XDRS elements
   - **Presentation** — user wants to create slides or a Marp deck for an existing XDRS document

2. If the type cannot be confidently inferred, ask the user one focused question: *"What type of XDRS document do you want to create — Policy, Skill, Research, Initiative, Article, or Presentation?"* Wait for the answer before proceeding.

### Phase 1.5: Prerequisites Gate — MUST complete before writing

For the target scope where the document will be created, run the prerequisites gate from the shared module at [prerequisites-gate.md](../.assets/prerequisites-gate.md). Substitute `[DOCUMENT TYPE]` with `document`. When routing to the policy skill, apply all local meta-policies found during the gate as mandatory conventions.

### Phase 2: Load and Follow Target Skill

Read the full content of the skill file for the inferred type, then follow all its phases and instructions exactly as if that skill had been activated directly.

| Document type | Skill file to read and follow |
|---|---|
| Policy (ADR / BDR / EDR) | [write-policy](../write-policy/SKILL.md) |
| Skill | [write-skill](../write-skill/SKILL.md) |
| Article | [write-article](../write-article/SKILL.md) |
| Research | [write-research](../write-research/SKILL.md) |
| Initiative | [write-initiative](../write-initiative/SKILL.md) |
| Presentation | [write-presentation](../write-presentation/SKILL.md) |

### Phase 3: Validate Mermaid Diagrams

1. After the delegated skill completes, scan all files written in this session for fenced ` ```mermaid ` code blocks.
2. For each diagram found, extract the content to a `.mmd` file in a temporary folder under the OS temp dir (create it only when the first diagram is found) and run:
   ```bash
   npx -y @mermaid-js/mermaid-cli -i <file>.mmd --quiet 2>&1
   ```
3. For each diagram that fails validation, report the error to the user and ask them to correct the diagram before saving.
4. Delete the temporary folder and its `.mmd` files when the run ends, including when halting.

### Constraints

- MUST read the full target SKILL.md before proceeding — do not rely on summaries or prior knowledge of the target skill.
- MUST follow all phases of the target skill from Phase 1 onward; do not skip any phase.
- MUST NOT create documents of a type not listed in the routing table above.
- When routing to the Policy skill, MUST also read `_core-adr-policy-016` ([016-policy-subjects.md](../../016-policy-subjects.md)) before choosing a subject — it contains the allowed subject list, descriptions, and disambiguation tiebreaker rules.
- When routing to the Policy skill, MUST also read `_core-adr-policy-017` ([017-policy-numbering-ranges.md](../../017-policy-numbering-ranges.md)) before choosing a policy number — it defines the subject-based block ranges that determine valid numbers for each subject.

## Anti-Patterns

- **Mistake:** Authoring the document directly from general knowledge of the target type instead of reading the target skill file.
  **Why it happens:** The router already knows roughly what a Policy or Skill looks like, so reading the full target skill feels redundant.
  **Instead:** Always read the full target SKILL.md and follow it phase by phase; this skill is a router, not an author.

- **Mistake:** Guessing the document type without asking when the request is genuinely ambiguous (e.g., could be Research or Article).
  **Why it happens:** Asking feels like it slows the user down.
  **Instead:** Ask the single focused disambiguation question in Phase 1 rather than guessing wrong and producing the wrong document type.

- **Mistake:** Creating a document type not present in the routing table (e.g., a generic README) by improvising a new template.
  **Why it happens:** The user's request doesn't map cleanly onto the six known types.
  **Instead:** MUST NOT create documents of a type not listed in the routing table; clarify with the user instead.
