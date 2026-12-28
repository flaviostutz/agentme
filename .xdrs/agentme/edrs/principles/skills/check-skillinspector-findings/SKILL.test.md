---
skill: check-skillinspector-findings
skill-version: "1.0.0"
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
- [ ] Skill prints `chat.md` unchanged, with the links to `findings.json` first and last, and nothing before or after it.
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
