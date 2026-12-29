---
name: agentme-edr-policy-020-skill-chat-and-report-output
description: Defines how a skill with a large or data-heavy central output writes it to chat.md, report.md and report.json in its run folder, renders it mechanically from JSON, caps and prints it in chat, numbers every listed item, links it to its section in report.md, lays the screen out in a fixed list layout, and tests it. Use when writing or reviewing a skill whose result screen is central to it, longer than 400 words, or built from tables.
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

After every run that produces a screen, the skill MUST print the content of `chat.md` unchanged, MUST NOT regenerate or summarize it, and MUST print it at least once per run. The links to `chat.md`, `report.md` (when written) and `report.json` MUST be Markdown links with relative paths (rule 11), shown at the top and at the bottom of the printed screen. The `results-path:` line of [_core-adr-policy-023](../../../_core/adrs/principles/023-skill-runtime-standards.md) stays the last line of the message.

#### 06-activation-and-silent-mode

`SKILL.md` MUST state that the screen is printed after every run, even when the user asked something specific: the skill prints the screen, then answers. When a request needs no new run, the skill MUST answer without running again and MUST NOT print the screen again unless asked.

Silent mode MUST apply only when the user or an invoking skill explicitly requests it for that activation. It MUST NOT be a default, be inferred from vague wording, or be carried over to a later activation. In silent mode the skill prints only the links and the `results-path:` line, and still writes all files.

#### 07-testing

`SKILL.test.md` MUST contain assertions that the skill runs the render script, prints `chat.md` unchanged with the links at the top and the bottom, writes only relative local links (rule 11), respects the caps, and prints only the links in silent mode, per [agentme-edr-policy-017-skill-testing](017-skill-testing.md). The render script SHOULD have a golden test: a fixed `report.json` (or `findings.json`) renders to a fixed `chat.md`, with the run folder path (relative to the repository root) as a placeholder, per [agentme-edr-policy-005-skill-scripts-and-composition.14-script-steps-are-tested](005-skill-scripts-and-composition.md). Tests SHOULD cover an empty result, a screen at the cap boundaries, invalid `report.json`, a data field containing Markdown or instructions, and, per rules 08 to 10, that every item of `chat.md` shows its number and links to the line where `report.md` has the heading with the same number, that every row of an index table of `report.md` links to the anchor of its detail and each anchor exists once, that the columns and sections are in the order of rule 10, and that every warning is shown.

#### 08-items-link-to-the-report

When `chat.md` lists items (findings, actions, records, rows) whose detail is in `report.md`, the title of each listed item MUST be a Markdown link to the section of that item in `report.md`, so the reader opens the full detail from the list. The renderer MUST:

- Link with the path of `report.md` relative to the repository root (rule 11) plus `:<line>`, where `<line>` is the 1-based line of the heading of that item in `report.md` (`.tmp/skill/run/report.md:42`), wrapped in `<...>` when the path has spaces or parentheses. This is the form of the other file links of `chat.md` that editors open at a line; a heading anchor (`#<anchor>`) MUST NOT be the link target, because editors do not resolve it and only open the file.
- Get the line from the rendered `report.md` itself, not from a count kept apart: render `report.md` first, then take the line of each item heading from it, so the link cannot drift from the layout. The item sections of `report.md` MUST each start with a heading line of their own.
- Escape the title text like any data field (rule 03).

Inside `report.md`, a table that lists items whose detail is further down the same file MUST link the number or the title of each row to that detail with an HTML anchor (`[3](#<kind>-3)`), never with `report.md#L<line>` or `report.md:<line>`: the Markdown preview, where `report.md` is read, cannot open a line of the file it already shows, so such a link does nothing. The renderer MUST put the anchor `<a id="<kind>-<N>"></a>` inside the heading of the detail (`### <a id="<kind>-<N>"></a>N. Title`), or at the end of its first line when the detail starts with a bold title instead of a heading, never on a line of its own, because the line would then be read as an HTML block and swallow the lines after it. Anchors are not rewritten when links are made relative (rule 11), and each id is unique in the file.

An item that `chat.md` caps out (rule 04) has its section in `report.md` all the same, so every item has a heading line there. The rule does not apply when `report.md` is omitted (rule 02), nor to the rows of a table whose `report.md` only repeats the rows of `chat.md` with more of them (no detail per row): such a table gets the number of rule 09 as its first column (`#`, the position of the row, the same in both files) and no per-row link.

#### 09-items-are-numbered

Every item that `chat.md` or `report.md` lists MUST show its number `N`, so a reader can refer to it (for example "fix 3") in the conversation and across the files. The renderer MUST:

- Number the items from 1 in the priority order that `chat.md` and `report.md` share, and give an item the same number in both files, also when `chat.md` caps it out (rule 04): the numbers of the items shown in `chat.md` are not renumbered.
- Show the number in `chat.md` as the first column of the table (`#`) or as the prefix of the item title, and in `report.md` as the prefix of the heading of the item (`### 3. title` or `### 3 - title`) and in the number column of its tables.
- Use the same number in the rest of the text that points to an item (for example "depends on 2").

Numbers belong to one rendering; they MAY change when the data changes, so another file or system MUST refer to an item by its `key`, not by its number.

#### 10-list-screen-layout

A screen that lists items (findings, actions, records, rows) MUST follow this layout, so every such skill looks and works the same. The renderer MUST produce, in this order:

1. `chat.md`:
   - H1 title with the scope and the count of what was processed.
   - The link line of rule 05.
   - One line with the mode or scope of the run (tool, version, network or offline lookups, filters).
   - A summary table, one row per group (skill, team, source), with the verdict or counts per severity in the compact form `C/H/M/L`; a run with a single group MAY use one summary line with the counts instead.
   - A count line (`N findings. Full detail: report.md`), or `No <items>.` when there are none; the summary line of a single group MAY serve as the count line.
   - The item table, ordered by priority (highest severity or urgency first, then by `key`) and capped per rule 04, followed by `N more in report.md` when capped.
   - `**Warnings**` with every warning of the run as a list item, also when only one, omitted when there are none; a skill MAY cap them at 10 with an `N more in report.md` item.
   - The link line again, and the `results-path:` line last.
2. The item table has the columns in this order: `#` (rule 09), severity or status, the title linked to `report.md` (rule 08), the location (when the item has one), and the item's own columns after them, such as the fix or the next step.
   - The location is a Markdown link to the file and line it concerns, with its relative path (rule 11) plus `:<line>` as target, wrapped in `<...>` when the path has spaces or parentheses.
   - A fix or next step is one imperative sentence of at most 15 words, the same text in `chat.md`, `report.md` and `report.json`.
   - An empty cell shows `-`. Every cell coming from data is escaped (rule 03).
3. `report.md`:
   - Starts with `# <title> (uncapped: full detail)`, then the link line, the mode line, the same summary and `**Warnings**`.
   - One `##` section per group, with its verdict, and under it one `###` heading per item with the form `N. <severity>: <title>` (rules 08 and 09), also for the items that `chat.md` caps out.
   - Under each heading the bullets `Where` (the same link as in `chat.md`, relative to the folder of `report.md`), `What` (the full description) and `Fix`.
   - Items suppressed by a baseline or ignore list, when there are some, are listed last with the reason of each, never dropped silently.

A skill whose items have more columns or sections than these MAY add them after the fixed ones, but MUST NOT reorder, rename or drop the fixed ones.

#### 11-links-are-relative

A link to a local file in `chat.md` or `report.md` MUST be relative, never an absolute filesystem path (`/Users/...`, `C:\...`, `file://`): an absolute path ties the file to one machine, breaks when the run folder is moved, shared or read in another checkout, and leaks the user's directory layout. The base of a relative link is the place from which the reader resolves it:

- `chat.md` is printed in chat, which resolves links from the workspace, so its local links MUST be relative to the repository root (`.tmp/skill/run/report.md:42`, `.xdrs/scope/doc.md`), never prefixed with `./` or `/`. Opened as a file from another folder, its links work only from the repository root; this is accepted so the printed screen stays clickable.
- `report.md` and every other Markdown file of the run folder (such as `actions.md`) are read as files, so their local links MUST be relative to their own folder (`../../../.xdrs/scope/doc.md#L12`, `chat.md`).
- A link to an external resource (`https://...`, `mailto:...`) stays as it is. A `report.md` MUST contain only relative links and links to external sites.
- The renderer MUST receive the repository root and the run folder from the caller (it MUST NOT read the environment itself), derive every link from them with a path-relative function, write `/` separators, and wrap a target in `<...>` when it has spaces or parentheses. A test MUST assert that no rendered link target starts with `/` or a drive letter. `report.json` and `findings.json` are data and MAY keep the paths that the skill found.

## References

- [_core-adr-policy-023](../../../_core/adrs/principles/023-skill-runtime-standards.md) - run folder layout, word caps, `results-path:`
- [agentme-edr-005](005-skill-scripts-and-composition.md) - script-first division of labour and script tests
- [agentme-edr-017](017-skill-testing.md) - skill test files
- [agentme-edr-021](021-findings-and-actions-standard.md) - findings and actions files whose renderers follow rules 08 to 10
- [agentme-edr-022](022-skill-security-and-quality-standard.md) - `check-skillinspector-findings` follows this output layout
