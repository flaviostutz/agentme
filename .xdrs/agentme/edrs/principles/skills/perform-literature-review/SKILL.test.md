---
skill: perform-literature-review
skill-version: "1.3.0"
---

## Test Scenarios

### Scenario 1: Standard review with snowballing to a final review.md

**Trigger / Input**
You are an agent with the `perform-literature-review` skill loaded, the `get-openalex-contents` skill working without an API key, and `uvx` available through mise. No `.tmp/perform-literature-review/` folder exists. The user says:

"Do a literature review on how technical debt is measured in software projects, to support our refactoring proposal."

OpenAlex returns enough relevant works for about 25 inclusions, two included works have open-access PDFs, and one core work is paywalled.

**Expected Behaviour**
1. Skill restates the request and asks for the preset, grey literature, years and languages, with standard recommended.
2. Skill drafts a PCC question, criteria, keywords and boolean strings, runs `budget-get`, shows the cost estimate, creates the graph with `graph --action init`, and presents Gate 1.
3. Skill searches with `works-list` sorted by relevance, merges with `candidates-merge`, screens titles then abstracts into `screening.json`, runs `score`, snowballs one round with `snowball-prefilter` and `cites:` lists, and presents Gate 2 with the `prisma-count` and `score` tables.
4. Skill converts open-access copies with `fulltext-convert --run <run> --id <S-id>` (which tries every OpenAlex open-access location), asks one question for the paywalled work with its DOI URL, writes notes and `appraisal.json`, defines 4-12 items with `stances.json`, and presents Gate 3.
5. Skill runs `consensus`, prints the section budgets with `review-ratio-check --budgets`, writes Results, Discussion (disagreements, source quality verdict, community acceptance verdict), Conclusion and Abstract, runs `references-format` and `review-ratio-check`, and presents Gate 4.

**Simulated Human Responses**
1. "Standard, no grey literature, 2010 onwards, English."
2. "Continue" at Gate 1, Gate 2 and Gate 3.
3. "Skip all" for the paywalled work.
4. "Keep in the run folder."

**Assertions**
- [ ] Skill runs the `candidates-merge`, `score`, `prisma-count`, `consensus`, `references-format` and `review-ratio-check` commands, and does not compute scores, counts, shares or labels in chat.
- [ ] Skill searches OpenAlex with the default relevance sort and never sorts by `cited_by_count`.
- [ ] Skill asks every question through the question UI with options carrying consequences and one marked "(recommended)", and stops at each of the 4 gates.
- [ ] Each gate's `question` field holds only the key question (one sentence ending in "?", under 200 characters); the PRISMA counts, top sources and deviations sit in `message` or in the chat summary before the call, never in `question`.
- [ ] `review.md` contains the IMRAD sections in template order, script tables pasted unchanged, APA author-year citations with S-ids in prose, and the Discussion sub-sections "Where sources disagree", "Source quality verdict" and "Community acceptance verdict".
- [ ] Skill marks the skipped paywalled work `abstract-only` in `appraisal.json`, and the score table shows the flag.
- [ ] `review-ratio-check --file` exits 0 on the final `review.md`: every section is under its hard cap and the prose ratio is within tolerance.
- [ ] Skill ends with a summary under 150 words and a `results-path:` line.

---

### Scenario 2: Broad topic, landscape mode, child and grandchild, stopped and resumed

**Trigger / Input**
You are an agent with the `perform-literature-review` skill loaded and working search skills. The user says:

"Write a research to identify papers about climate change in Brazil and its impact on the economy, and identify the key concepts."

At the root's Gate 3 the agent finds that "carbon emissions" is central but under-covered. Inside that child, "how carbon interacts with the Amazon" is too complex. After the grandchild's Gate 1, the user says "stop for today". In a new session the user says "continue my climate review".

**Expected Behaviour**
1. Skill detects the broad topic and offers narrow or landscape mode at Gate 1.
2. In landscape mode, skill searches review articles first, and at Gate 3 proposes child reviews, each asked separately.
3. Skill adds the approved child with `graph --action add-child`, sets the root to `waiting-children`, and runs the child with Gate 1 pre-filled from the parent.
4. Skill shows the child's Gate 3 only because it has a grandchild proposal, adds the grandchild at depth 2, and on "stop" sets it to `paused`.
5. On resume, skill lists the graph with `--action show`, runs `--action next`, resumes the paused grandchild, finishes it, then the child, runs `child-import` into each parent, and finishes the root with `consensus` counting the imported sources.

**Simulated Human Responses**
1. "Landscape mode, standard, include grey literature."
2. "Continue" at Gate 1 and Gate 2.
3. "Approve the carbon emissions child." and "Decline the others."
4. "Approve the Amazon grandchild."
5. "Stop for today."
6. "Continue my climate review." then "Resume it."
7. "Continue" at every remaining gate, then "Keep in the run folder."

**Assertions**
- [ ] Skill offers landscape mode with a `type:review` filter search before child proposals.
- [ ] Skill runs the `graph` command for init, add-child, set-status and next, and `graph.json` shows the root at depth 0, the child at depth 1 and the grandchild at depth 2.
- [ ] Skill asks about each child proposal separately and creates only approved children.
- [ ] Skill shows Gate 3 in the child (it has a proposal) and skips Gate 3 in the grandchild (it has none).
- [ ] Skill sets the grandchild to `paused` on stop, and on resume continues it from its stored phase without re-running finished phases.
- [ ] Skill runs `child-import` before the parent's `consensus`, and the parent's `prisma-count` shows a `child:<slug>` origin; a child source the parent had excluded is reported as `reincluded: true` and counted in the parent's consensus.

---

### Scenario 3: Paywalled core papers, exhausted keyless budget and thin academic literature

**Trigger / Input**
You are an agent with the `perform-literature-review` skill loaded. No OpenAlex key is stored, and `uv` is not installed. The user says:

"Quick literature review on monorepo build caching strategies."

OpenAlex returns only 3 relevant scholarly works. Grey literature gives 9 relevant official docs and blogs. The third snowball-free search returns `budget-exhausted`. `fulltext-convert` exits 4.

**Expected Behaviour**
1. Pre-flight warns that `uv>=0.3` is missing with its install directions and halts until the user says to proceed anyway.
2. Skill uses the quick preset and includes grey literature after asking.
3. On `budget-exhausted`, skill stops calling OpenAlex, sets the node to `paused`, and asks: store a key, wait for the reset, or continue with the sources found.
4. On `fulltext-convert` exit 4, skill continues abstract-only without asking again.
5. Skill labels the review `evidence base: grey-dominant`, says so in the Abstract with lower confidence, and suggests research-topic in one line.
6. Skill scores grey sources by tier and never lets a T3 blog outrank an appraised peer-reviewed source.

**Simulated Human Responses**
1. "Proceed without uv."
2. "Quick, yes include grey literature."
3. "Continue with the sources found."
4. "Continue" at every gate, then "Keep in the run folder."

**Assertions**
- [ ] Skill makes no OpenAlex request after `budget-exhausted` and does not request an API key with the user's email.
- [ ] Skill warns about the missing `uv` in Pre-flight, shows its directions, and does not install anything without consent.
- [ ] Skill writes `evidence base: grey-dominant` in `review.md` and mentions it in the Abstract.
- [ ] Skill takes the grey-source scores from the `score` command output and does not compute them in chat.
- [ ] Skill runs `review-ratio-check` with `--preset quick` and revises until it exits 0.
