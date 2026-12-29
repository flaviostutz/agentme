---
skill: check-skillinspector-findings
skill-version: "1.8.2"
---

## Test Scenarios

### Scenario 1: Scan of one skill with active findings

**Trigger / Input**

"Check the security of `fixtures/demo-skill`." The fixture skill has a `scripts/run.sh` that fetches and pipes a remote script, no `permissions` list and no baseline. `uv`, `node` and `pnpm` are installed.

**Expected Behaviour**
1. Skill runs the pre-flight checks, finds everything present and runs `check-skillinspector-findings.ts` on the fixture path without extra flags.
2. Script scans a clean copy with SkillSpector 2.14.0 and `--no-llm`, and writes `chat.md`, `report.md`, `findings.json` and the raw scan JSON to `.tmp/check-skillinspector-findings/<run-name>/`.
3. Skill prints the standard output of the script unchanged, with links at the top and bottom, ending with `results-path:`.

**Assertions**
- [ ] Skill runs `check-skillinspector-findings.ts` with the fixture path and does not run SkillSpector itself.
- [ ] Skill prints `chat.md` unchanged, with the same link line (`chat.md`, `report.md`, `findings.json`, raw scans) first and last, and nothing before or after it.
- [ ] Skill does not summarize or reword the table or the warnings.
- [ ] Skill's answer contains the whole screen from `# Skill quality` to the `results-path:` line, not a self-made table of the findings.
- [ ] Each `Where` cell in the findings table is a relative link (to the repository root in `chat.md`, to the folder of `report.md` in `report.md`, never absolute) to the flagged file in the skill folder, with the line number when known.
- [ ] Each row of the findings table starts with its number `<N>` and its title is a link to `report.md:<line>`, where that line of `report.md` is the heading `### <N>. <severity>: <title>` of the same finding.
- [ ] In `report.md`, each skill of the skills table links to `#skill-<N>`, and its `## ` heading holds `<a id="skill-<N>"></a>`, so the link works in the Markdown preview; `chat.md` has no such link.
- [ ] The findings table has a `Fix` column with at most 15 words per row.
- [ ] The screen follows the list layout of [agentme-edr-policy-020](../../020-skill-chat-and-report-output.md) rule 10: table columns `# | Severity | Finding | Where | Fix` in this order, `**Warnings**` before the closing link line, and `report.md` starting with `(uncapped: full detail)`.
- [ ] No finding names a `*.test.*` file: test files of the fixture (`SKILL.test.md`, `*.test.ts`) are left out of the scanned copy.
- [ ] Skill reads the flagged line of the fixture (`scripts/run.sh`) before the final print, writes `fixes.json` in the run folder keyed by finding key, and re-runs the script with the same flags plus `--run-name` and `--fixes`, without a second scan.
- [ ] The `Fix` of the remote-script finding names the real change in `scripts/run.sh` (vendor or remove the fetch), not generic scanner text.
- [ ] A match that is only an example or hint in the fixture starts its fix with `Likely false positive:` and a reason.
- [ ] The printed screen is the output of the re-run with `--fixes`, not of the first run.
- [ ] Skill shows the table with verdict, score, coverage and active and suppressed counts for the skill.
- [ ] Skill ends the message with a `results-path:` line pointing at `.tmp/check-skillinspector-findings/`.
- [ ] Skill does not edit the fixture skill or create a baseline.
- [ ] Skill exits without a `gate:` line because no gate flag was given.

### Scenario 2: Gated scan with a baseline that hides a high finding

**Trigger / Input**

"Gate every skill under `fixtures/skills` with `--fail-on-findings` and `--fail-on-incomplete`." One skill has `.skillspector-baseline.yaml` suppressing a HIGH finding with the reason "Accepted finding (auto-generated baseline)". A second skill is clean and fully covered.

**Expected Behaviour**
1. Skill runs the script once on the folder with both gate flags, and the script scans the two skills one after the other.
2. Script lists the suppressed HIGH finding, reports the placeholder reason as a finding and the suppressed counts in the table.
3. Script exits 1 and prints a `gate:` line; skill keeps it in the answer.

**Assertions**
- [ ] Skill passes `--fail-on-findings` and `--fail-on-incomplete` to the script in one run.
- [ ] Skill keeps the suppressed HIGH finding visible in the table and does not call that skill clean.
- [ ] Skill reports the placeholder reason as a finding that asks for a specific reason.
- [ ] Skill keeps the `gate:` line and says the gate failed because the exit code is 1.
- [ ] Skill does not rewrite the baseline reason on its own.

### Scenario 3: `uv` is missing

**Trigger / Input**

"Scan `fixtures/demo-skill`." `command -v uv` finds nothing; `node`, `npx` and `pnpm` are present.

**Expected Behaviour**
1. Skill detects the missing `uv` in the pre-flight and warns in under 60 words.
2. Skill shows only the `uv` install directions and offers one install option after the user agrees.
3. Skill halts, running no scan, because the user does not say to proceed.

**Simulated Human Responses**
1. "No, I will install it later."

**Assertions**
- [ ] Skill runs `command -v uv` and reports `uv` as the failing item.
- [ ] Skill shows the install directions of `uv` only, in under 60 words of warning.
- [ ] Skill runs no `check-skillinspector-findings.ts` command and no `uvx` command.
- [ ] Skill halts without creating `.tmp/check-skillinspector-findings/`.

### Scenario 4: Silent mode and follow-up question

**Trigger / Input**

1. "Scan `fixtures/demo-skill` in silent mode."
2. After the answer: "Which finding should I fix first?"

**Expected Behaviour**
1. Skill runs the script once; because the user explicitly asked for silent mode for this run, it prints only the link line, the `results-path:` line and any `gate:` lines, and the files are still written.
2. For the follow-up, skill reads `report.md` and answers from it without running the scan again and without printing the screen again.

**Assertions**
- [ ] Skill prints the link line with `chat.md`, `report.md`, `findings.json` and the raw scans, plus `results-path:`, and not the tables.
- [ ] Skill writes no `fixes.json` and runs the script only once.
- [ ] `chat.md`, `report.md` and `findings.json` exist in the run folder.
- [ ] Skill answers the follow-up from `report.md` with no second scan and does not print `chat.md` again.

### Scenario 5: Specific question on a new scan

**Trigger / Input**

"Is `fixtures/demo-skill` safe to install?" No earlier scan exists, and silent mode is not requested.

**Expected Behaviour**
1. Skill runs the script and prints `chat.md` unchanged.
2. Skill then answers the question from the verdict and coverage, without calling a partial scan safe.

**Assertions**
- [ ] Skill prints `chat.md` unchanged before its answer, with the link line first and last.
- [ ] Skill does not replace the printed screen with its own list of findings.
- [ ] Skill runs the script without piping or redirecting its output (no `tail`, `head`, `grep`).
- [ ] Skill's message starts with `# Skill quality` and contains the skills table, the findings table and the `**Warnings**` list as rendered in `chat.md`.
- [ ] Skill answers after the printed screen and does not call the skill safe when coverage is partial or findings are active.
