---
skill: compile-skill-bundle
skill-version: "2.7.0"
---

## Test Scenarios

### Scenario 1: Compile a skill with a skill dependency and a script library

**Trigger / Input**

"Compile `.xdrs/agentme/edrs/principles/skills/optimize-skill` into a zip I can send to a colleague." The skill declares `deps-skills: "../refine-plan-mode/SKILL.md"` and its scripts import nothing outside the skill.

**Expected Behaviour**

The skill runs its Pre-flight, runs `plan`, prints the screen, runs `compile`, prints the screen, runs `verify`, prints the screen, reads `SKILL.md.diff` and ends with the zip path and `results-path:`.

**Assertions**

- [ ] Skill checks `node`, `pnpm`, `npm`, `git`, `zip`, `unzip` and `python3` with `command -v` before running the script.
- [ ] Skill runs `plan` before `compile` and `verify` after `compile`, all through the script and never by copying files by hand.
- [ ] Each table of `chat.md` and `report.md` starts with a `#` column numbered from 1, and `report.md` starts with `# <title> (uncapped: full detail)`.
- [ ] Skill prints each `chat.md` unchanged, with the links at the top and the bottom (relative to the repository root, never an absolute path), and does not summarize it.
- [ ] The bundle folder in the run folder holds only files, with `SKILL.md`, `bundling.json` and `refine-plan-mode_SKILL.md`.
- [ ] Skill reads `SKILL.md.diff` and reports only the generated Pre-flight, the merged `deps-bin`, renamed paths and links turned into plain text as differences.
- [ ] The final message ends with a `results-path:` line pointing to `.tmp/compile-skill-bundle/optimize-skill/`.

### Scenario 2: A blocker is fixed in the source, never in the bundle

**Trigger / Input**

"Compile `get-azure-devops-contents`." Its `SKILL.md` links `../skill-commons/SKILL.md` in `## Instructions` without a `deps-skills` entry.

**Expected Behaviour**

`plan` exits 1 and reports the link blocker; the skill proposes the frontmatter or link change in the source, asks for approval, edits the source, reruns `plan` until it has no blockers and then compiles.

**Simulated Human Responses**
1. "Yes, add it to deps-skills."

**Assertions**

- [ ] Skill does not run `compile` while `plan` reports blockers.
- [ ] Skill asks for approval before editing the source `SKILL.md`, with a question that states the options and their consequences.
- [ ] Skill edits the source skill, never a file inside the compiled folder.
- [ ] Skill reruns `plan` after the edit and shows a screen without blockers before compiling.

### Scenario 3: A missing command stops the skill

**Trigger / Input**

"Compile `get-github-contents`", on a machine where `zip` is not installed.

**Expected Behaviour**

The Pre-flight finds `zip` missing, warns in under 60 words, shows the install directions of `zip` only, offers to run one only after the user agrees, and halts when the user answers "I will install it myself".

**Simulated Human Responses**
1. "I will install it myself."

**Assertions**

- [ ] Skill shows the install directions of `zip` only, before running any install command.
- [ ] Skill runs no `plan`, `compile` or `verify` command while `zip` is missing.
- [ ] Skill halts after the user declines and reports which command is missing.

### Scenario 4: Recompile only what changed

**Trigger / Input**

"I changed `libs/skill-commons`, update the bundle of `get-github-contents`." A bundle already exists in the run folder.

**Expected Behaviour**

The skill runs `status`, shows the changed sources, runs `compile` and `verify`, and reports unchanged files that were reused.

**Assertions**

- [ ] Skill runs `status` before `compile`.
- [ ] Skill prints the `status` screen and mentions the changed source files and the recorded versus current commit.
- [ ] Skill does not delete the run folder or rebuild by hand; the compile reports unchanged files as reused.
- [ ] Skill runs `verify` after `compile` and ends with `results-path:`.

### Scenario 5: Silent mode and no re-run for a follow-up

**Trigger / Input**

An invoking skill asks for silent mode when compiling `optimize-skill`; afterwards the user asks "how many files are in the bundle?".

**Expected Behaviour**

In silent mode the skill prints only the links and the `results-path:` line; the follow-up is answered from `report.json` without a new run.

**Assertions**

- [ ] In silent mode the skill prints only the three links and the `results-path:` line.
- [ ] The follow-up answer reads `report.json` and does not run the script again.
- [ ] The follow-up does not reprint the screen.

### Scenario 6: A skill that tells to run a make target

**Trigger / Input**

"Compile `.xdrs/agentme/edrs/principles/skills/perform-literature-review`." Its dependency `get-openalex-contents` says to store a key with `make -C <skill-dir> setup-secrets`, and declares `make` and `mise` in `deps-bin`.

**Expected Behaviour**

The compiler writes the command of the `setup-secrets` recipe into the bundled text, so the bundle needs no `Makefile`, `make` or `mise`.

**Assertions**

- [ ] No `make` command and no `Makefile` remain in the bundle, and the Pre-flight and the merged `deps-bin` do not list `make` or `mise`.
- [ ] The bundled text shows `bash -c '...'` with `npx -y cross-keychain@2.0.0 set get-openalex-contents api-key --password-stdin`, in code spans, with `|` escaped as `\|` in the table row.
- [ ] The requirement "`make` and `mise` only for ..." is gone from the Requirements list.
- [ ] `SKILL.md.diff` lists the replacements as `makefile-inline` edits and `verify` passes.

### Scenario 7: A Python package whose `__init__.py` has code

**Trigger / Input**

"Compile `.xdrs/_local/bdrs/finance/skills/manage-investment-portfolio`." Its `app/reports/__init__.py` defines functions that `pm.py` imports with `from portfolio_manager.app import reports`.

**Expected Behaviour**

The compiler flattens the `__init__.py` into a module named after the package and rewrites the imports, instead of blocking.

**Assertions**

- [ ] The compile has no blockers and the bundle holds `scripts_src_portfolio_manager_app_reports.py`.
- [ ] No other `__init__.py` file is in the bundle, and the imports of the package resolve to the flat module.
- [ ] `bundling.json` lists the module under `py-modules` and `verify` passes.

---

### Scenario 8: Stale wording is rewritten

**Trigger / Input**

"Compile `.xdrs/agentme/edrs/application/skills/get-github-contents`." The source says the scripts are "declared in `deps-scripts`", cites "`pnpm` 10+" and runs `tsx scripts/src/adapters/cli/get-github-contents.ts` from an embedded skill.

**Expected Behaviour**

The compiler rewrites the prose that the bundling made untrue, per rule 14 of [agentme-edr-policy-006](../../006-flat-skill-bundling.md).

**Assertions**

- [ ] No bundled Markdown says "declared in `deps-scripts`" or "`pnpm` 10+" for a TypeScript bundle.
- [ ] Every command that runs a bundled file with `tsx`, `node` or `python` starts its path with `<skill-dir>/`.
- [ ] The version check of `go` in a generated Pre-flight uses `go version`.

### Scenario 9: Optional SkillSpector scan after verify

**Trigger / Input**

"Compile `.xdrs/agentme/edrs/application/skills/get-azure-devops-contents` and check how risky the bundle looks." `verify` passes; `uvx` is installed.

**Expected Behaviour**

After `verify`, the skill asks whether to run the SkillSpector scan, runs the static scan on the bundle folder when the user agrees, reports the score and findings and ends with the zip path and `results-path:`.

**Simulated Human Responses**
1. "Run the static scan."

**Assertions**

- [ ] Skill asks before scanning, with a question that has a context line, the options with consequences (including the OSV.dev lookup) and a "(recommended)" prefix.
- [ ] Skill runs `skillspector scan` on `<run folder>/<skill>` with `--no-llm` and writes `skillspector.md` and `skillspector.json` in the run folder.
- [ ] Skill treats exit code 1 as a finished scan with a DO NOT INSTALL verdict, not as a failure.
- [ ] Skill reports the score, the recommendation and the coverage, and groups findings by rule id with file and line, marking likely false positives.
- [ ] Skill does not edit any file in the bundle folder; real findings are fixed in the source and the compile is repeated.
- [ ] The final summary includes the score and ends with a `results-path:` line.

### Scenario 10: The scan is skipped

**Trigger / Input**

"Compile `optimize-skill`" in silent mode, and in a second run the user answers "Skip" to the scan question.

**Expected Behaviour**

In silent mode no scan question is asked and no scan runs; in the second run the skill finishes without running SkillSpector and says it was skipped.

**Simulated Human Responses**
1. "Skip."

**Assertions**

- [ ] In silent mode the skill asks no scan question and runs no `skillspector` or `uvx` command.
- [ ] After "Skip" the skill runs no scan and writes no `skillspector.*` file.
- [ ] The final summary states that the scan was skipped.
