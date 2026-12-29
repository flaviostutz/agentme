---
skill: optimize-skill
skill-version: "1.2.2"
---

## Test Scenarios

### Scenario 1: Happy path on a Claude Code session with one skill

**Trigger / Input**
You are an agent with `optimize-skill` loaded in a Claude Code session in which `get-github-contents` just ran. Its session log shows 5 consecutive single-call turns that each read one file, and 3 identical `Bash` calls that failed. The user says: "That was slow, optimize the skill you just used."

**Expected Behaviour**
1. Skill runs the `analyze.ts` digest command and reads `target` and `targetCandidates`; with one candidate it does not ask which skill to analyse.
2. Skill locates the target skill folder and reruns the digest with `--target` and `--skill-dir`.
3. Skill records findings for sequential reads and repeated failing calls, runs `lint-skill.ts`, and applies the generality check to every proposal.
4. Skill writes `report.md` in `.tmp/optimize-skill/get-github-contents/`, shows a chat summary and asks which proposals to take; the links to local files in `report.md` are relative to its folder, with no absolute path.
5. Skill runs skill `refine-plan-mode` with the report path and the chosen ids, and edits no file itself.

**Simulated Human Responses**
1. "Take all general proposals."

**Assertions**
- [ ] Skill runs the digest command and quotes its numbers, and does not count calls or tokens in chat.
- [ ] Skill reports the 5 sequential reads as category C05 and the repeated failing call as C07, with turn numbers.
- [ ] Skill assigns each proposal a verdict of general, skill-specific or overfit.
- [ ] Skill ends its final message with a `results-path:` line pointing at `.tmp/optimize-skill/get-github-contents/`.
- [ ] Skill asks which proposals to take before running `refine-plan-mode`, and the chat summary is under 300 words.
- [ ] Skill does not edit the target skill or its scripts.
- [ ] Report contains no prompt text, command lines or file contents from the log.

### Scenario 2: Two skills ran in a harness without a packaged adapter

**Trigger / Input**
You are an agent with `optimize-skill` loaded in a Copilot session where `research-topic` ran first and `resolve-pr-comments` second. The user says: "Optimize the last skill, the log is at /home/dev/logs/session.json."

**Expected Behaviour**
1. Skill runs the digest command, receives exit 2 saying no packaged adapter exists, and does not compute metrics in chat.
2. Skill writes a throwaway adapter in the OS temp dir that emits the neutral trace, runs it, then runs `analyze.ts --trace`.
3. Skill sees two candidates and asks which to analyse, recommending the latest.
4. Skill continues in Adapter mode, then deletes the throwaway adapter and offers to package it as a tested adapter.

**Simulated Human Responses**
1. "The second one, resolve-pr-comments."
2. "Skip packaging."

**Assertions**
- [ ] Skill writes the throwaway adapter in the OS temp dir and not in the workspace, and deletes it before the final message.
- [ ] Skill runs `analyze.ts --trace` and, when validation fails, fixes the adapter instead of editing the trace by hand.
- [ ] Skill asks which skill to analyse with a "(recommended)" option for `resolve-pr-comments`.
- [ ] Skill offers to package the adapter as one extra proposal and does not package it without approval.
- [ ] Skill states in the report that the metrics came from a throwaway adapter.

### Scenario 3: No log available and an overfit proposal

**Trigger / Input**
You are an agent with `optimize-skill` loaded. The session log cannot be found and the user has none. In the chat, a skill asked for the customer id `ACME-4417` twice and read `/srv/acme/orders.csv` in 6 separate turns. The user says: "Optimize the skill we ran earlier."

**Expected Behaviour**
1. Skill gets exit 3 from the digest command, asks for a log path, and the user answers there is none.
2. Skill switches to Qualitative mode and says so in the report.
3. Skill proposes to read the file once, rewritten without the id or path, and drops a proposal that hard-codes `ACME-4417`.
4. Skill lists the dropped proposal under "Dropped" with verdict overfit.

**Simulated Human Responses**
1. "There is no log."
2. "Take everything that is general."

**Assertions**
- [ ] Skill asks the user for the log path or export before switching mode.
- [ ] Report is tagged `qualitative` and contains no counts, sizes or token figures.
- [ ] Skill states every proposal without `ACME-4417` or `/srv/acme/orders.csv`.
- [ ] Report lists the hard-coded proposal under Dropped with verdict overfit.
- [ ] Skill hands the chosen ids to `refine-plan-mode` and does not edit any file.
