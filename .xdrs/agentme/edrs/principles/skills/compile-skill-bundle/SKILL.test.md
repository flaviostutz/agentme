---
skill: compile-skill-bundle
skill-version: "2.0.0"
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
- [ ] Skill prints each `chat.md` unchanged, with the links at the top and the bottom, and does not summarize it.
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
