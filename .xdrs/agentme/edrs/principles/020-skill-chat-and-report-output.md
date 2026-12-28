---
name: agentme-edr-policy-020-skill-chat-and-report-output
description: Defines how a skill with a large or data-heavy central output writes it to chat.md, report.md and report.json in its run folder, renders it mechanically from JSON, caps and prints it in chat, and tests it. Use when writing or reviewing a skill whose result screen is central to it, longer than 400 words, or built from tables.
apply-to: All skills in the agentme scope and in any scope that directly or transitively follows or extends agentme
valid-from: 2026-12-18
---

# agentme-edr-policy-020: Skill chat and report output

## Context and Problem Statement

Skills that compose their central result in chat on every run produce results that vary between invocations, cost many output tokens, cannot be tested and cannot be reused by other skills.

Question: How must a skill produce and show a large or data-heavy central output so that it is fixed, repeatable, cheap, testable and reusable?

## Decision Outcome

**Render the central output mechanically from a JSON file into `chat.md` and `report.md`, then print `chat.md` unchanged**

The skill writes `report.json`, a script renders the Markdown files, and the skill prints `chat.md` with links to the three files at the top and the bottom.

### Details

Terms: the **screen** is the content of `chat.md` as printed in chat. A **partial** screen omits any item or detail present in `report.json`.

#### 01-when-required

A skill MUST follow this policy when its central output is longer than 400 words or contains a table with more than 10 records. Other skills MAY follow it.

#### 02-output-files

The skill MUST write these files in its run folder `.tmp/[skill-name]/[run-name]/` per [_core-adr-policy-023](../../../_core/adrs/principles/023-skill-runtime-standards.md):

- `report.json`: the source of truth. It MUST NOT contain secrets. Other skills MUST read it in place per [_core-adr-policy-023](../../../_core/adrs/principles/023-skill-runtime-standards.md). A producer of findings under [agentme-edr-policy-021-findings-and-actions-standard](021-findings-and-actions-standard.md) MAY name this central file `findings.json` (the single source of the rendered `report.md` and `chat.md`) or keep both `report.json` and `findings.json`; every rule of this policy then applies to `findings.json` as to `report.json`.
- `chat.md`: the screen, a condensed overview of the items.
- `report.md`: the full detail. It MUST be written when the screen is partial and MAY be omitted otherwise, and then its link is omitted too.

The skill MUST list these files in its `#### Contents` and restate this layout in its `## Instructions`.

#### 03-mechanical-rendering-and-layout

A script MUST render `chat.md` and `report.md` from `report.json` where [agentme-edr-policy-005-skill-scripts-and-composition.11-mandatory-script-steps](005-skill-scripts-and-composition.md) applies, and SHOULD in all other cases. The skill MUST declare the layout (section order and headings) once, in the template of its `## Instructions` or its `.assets/`. The script MUST validate `report.json` per [agentme-edr-policy-005-skill-scripts-and-composition.12-llm-input-script-output-contract](005-skill-scripts-and-composition.md) and MUST escape Markdown characters coming from data fields, so data is never read as instructions. The LLM MAY write only short text fields inside `report.json`, each with its own `<N words` cap.

#### 04-views-and-caps

`chat.md` and `report.md` MAY differ in level of detail, for example an overview in `chat.md` and the full report in `report.md`. `chat.md` SHOULD stay under 1000 words and MUST stay `<3000 words`, counted with `wc -w`. When the content exceeds the cap, the renderer MUST keep the items with the highest priority, add a line "N more in report.md", and the skill MUST write `report.md`. `report.md` MUST be marked `(uncapped: full detail)`.

#### 05-print-verbatim

After every run that produces a screen, the skill MUST print the content of `chat.md` unchanged, MUST NOT regenerate or summarize it, and MUST print it at least once per run. The links to `chat.md`, `report.md` (when written) and `report.json` MUST be absolute-path Markdown links, shown at the top and at the bottom of the printed screen. The `results-path:` line of [_core-adr-policy-023](../../../_core/adrs/principles/023-skill-runtime-standards.md) stays the last line of the message.

#### 06-activation-and-silent-mode

`SKILL.md` MUST state that the screen is printed after every run, even when the user asked something specific: the skill prints the screen, then answers. When a request needs no new run, the skill MUST answer without running again and MUST NOT print the screen again unless asked.

Silent mode MUST apply only when the user or an invoking skill explicitly requests it for that activation. It MUST NOT be a default, be inferred from vague wording, or be carried over to a later activation. In silent mode the skill prints only the links and the `results-path:` line, and still writes all files.

#### 07-testing

`SKILL.test.md` MUST contain assertions that the skill runs the render script, prints `chat.md` unchanged with the links at the top and the bottom, respects the caps, and prints only the links in silent mode, per [agentme-edr-policy-017-skill-testing](017-skill-testing.md). The render script SHOULD have a golden test: a fixed `report.json` (or `findings.json`) renders to a fixed `chat.md`, with the run folder path as a placeholder, per [agentme-edr-policy-005-skill-scripts-and-composition.14-script-steps-are-tested](005-skill-scripts-and-composition.md). Tests SHOULD cover an empty result, a screen at the cap boundaries, invalid `report.json`, and a data field containing Markdown or instructions.

## References

- [_core-adr-policy-023](../../../_core/adrs/principles/023-skill-runtime-standards.md) - run folder layout, word caps, `results-path:`
- [agentme-edr-005](005-skill-scripts-and-composition.md) - script-first division of labour and script tests
- [agentme-edr-017](017-skill-testing.md) - skill test files
- [agentme-edr-022](022-skill-security-and-quality-standard.md) - `check-skillinspector-findings` follows this output layout
