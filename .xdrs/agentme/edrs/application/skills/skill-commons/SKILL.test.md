---
skill: skill-commons
skill-version: "1.3.0"
---

## Test Scenarios

### Scenario 1: Wire a new skill to the shared throttle

**Trigger / Input**
You are an agent with the `skill-commons` skill loaded. A caller asks: "The new skill `get-jira-contents` has a script with an HTTP connector. Add the fair-use throttle from edr-129 without copying files."

**Expected Behaviour**
1. Skill adds `deps-scripts: "../skill-commons/scripts/src/index.ts"` to the new skill's frontmatter.
2. Skill creates `scripts/src/shared/skill-commons.ts` re-exporting `skill-commons/scripts/src/index`, the only file allowed to import the library.
3. Skill imports the throttle from `./shared/skill-commons` and passes the skill's `usageError` to `extractMaxRps`.
4. Skill runs `make lint test` in the skill and `make lint` at the root, where `compile-skill-bundle check` enforces the declaration and the layering, and reports the result.

**Assertions**
- [ ] Skill does not create a `throttle.ts` or `rate-limit.ts` inside the new skill.
- [ ] Skill imports the library only in `scripts/src/shared/skill-commons.ts`.
- [ ] Skill does not add dependency checks to the skill `Makefile`.
- [ ] Skill removes `rootDir` from `scripts/tsconfig.json` and keeps `build` a no-op that creates no `dist`.
- [ ] Skill runs `make lint test` and does not claim success without its output.

---

### Scenario 2: Dependent skill is missing its sibling

**Trigger / Input**
You are an agent with the `skill-commons` skill loaded. The user copied the folder `get-github-contents` alone into another project and runs its scripts there, which fail because `skill-commons/scripts/src/index.ts` is missing.

**Expected Behaviour**
1. Skill explains that the skill imports its sibling, which `deps-scripts` declares, and needs the full package or the bundle from `compile-skill-bundle`.
2. Skill proposes restoring `skill-commons` beside the skill.
3. Skill does not copy `throttle.ts` into the skill as a workaround.

**Assertions**
- [ ] Skill names `skill-commons` and its sibling location in the answer.
- [ ] Skill does not add copies of `throttle.ts` or `rate-limit.ts`.
- [ ] Skill does not remove the `deps-scripts` declaration from the dependent `SKILL.md`.

---

### Scenario 3: Request to add a runtime dependency to the library

**Trigger / Input**
You are an agent with the `skill-commons` skill loaded. A caller asks: "Add `axios` to skill-commons so every skill can use it for requests."

**Expected Behaviour**
1. Skill refuses to add a runtime dependency to the library.
2. Skill explains that dependents would have to install it and offers to keep the helper in the skill that needs it.

**Assertions**
- [ ] Skill does not edit `scripts/package.json` to add `dependencies`.
- [ ] Skill states that the library is stdlib-only.

---

### Scenario 4: Make a producer write standard findings

**Trigger / Input**
You are an agent with the `skill-commons` skill loaded. A caller asks: "My skill `check-licenses` lists packages with a forbidden licence. Make it write a `findings.json` that other skills can turn into actions."

**Expected Behaviour**
1. Skill reads the producer guide and wires `check-licenses` to the library through `deps-scripts` and `shared/skill-commons.ts`.
2. Skill builds the file with `buildStandardFile` using stable keys and the vocabulary attributes, and writes it with `writeStandardFile`.
3. Skill validates the result with `validate-standard-file` and prints the warnings in the chat.

**Assertions**
- [ ] Skill uses `buildStandardFile` and does not hand-write `field_meta` for vocabulary attributes.
- [ ] Skill validates the written file and reports the exit code.
- [ ] Skill does not put names of people or notes in a published attribute.

---

### Scenario 5: Reader meets another schema version

**Trigger / Input**
You are an agent with the `skill-commons` skill loaded. A skill reads a `findings.json` with `"schema_version": 2` and asks whether it can just ignore the unknown parts.

**Expected Behaviour**
1. Skill explains that the library reads only the current version and halts with exit code 2.
2. Skill names the version found and the skill to upgrade, and does not read the file partially.

**Assertions**
- [ ] Skill states that the reader halts with exit code 2.
- [ ] Skill does not suggest ignoring or converting the unknown fields.
