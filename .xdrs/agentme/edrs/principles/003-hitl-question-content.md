---
name: agentme-edr-policy-003-hitl-question-content
description: >
  Defines what every question an AI agent asks a human (clarifying, decision, approval, or
  phase-gate question) must contain: a short title with context, options with their consequences,
  a "(recommended)" prefix on the preferred option, text that stands on its own, and one
  question-UI layout for all skills (key question as the title, details as smaller context). Use when
  writing skills with human-in-the-loop (HITL) questions, or whenever an agent asks a human to
  decide something.
apply-to: Any AI agent question to a human (clarifying, decision, approval, or phase gate), inside or outside skills, in agentme and scopes that follow or extend it.
valid-from: 2026-09-23
---

# agentme-edr-policy-003: HITL question content

## Context and Problem Statement

Agents often ask humans short questions such as "Choose which option? A or B?". Without the surrounding context, the human cannot evaluate the trade-off and either guesses or has to investigate alone. Overlong questions get skimmed.

Question: What must every agent question to a human contain so the human can decide quickly without further investigation?

## Decision Outcome

**Compact, self-contained decision questions**

Every question MUST be short and self-contained: a title with one line of context, options that state their consequences, and a "(recommended)" prefix on the preferred option.

### Details

A HITL question is any point where an agent pauses and asks a human for input: clarifying questions, choices between options, approvals of writes or destructive actions, and phase-gate confirmations. Pure information requests with no decision weight (e.g. "What is the repository URL?") MAY omit options and the recommendation.

#### 01-context-must-precede-every-question

Right after its title, every question MUST give a context line stating what was found and the relevant current state. A question MUST NOT consist of a title and option labels only. The context MAY link the file, section, or system involved and MAY say why the agent cannot resolve the point alone.

#### 03-each-option-must-state-consequences

Every option MUST state what it does and its most decision-relevant consequences, chosen from: benefit, cost or risk, relative effort, reversibility, and anything it postpones. Options MUST be distinguishable by their consequences, not only by their labels.

#### 05-questions-must-be-self-contained

The human MUST be able to decide from the question text alone, without scrolling back to earlier rounds or opening files. Terms not defined earlier in the same message MUST be explained in plain words. When several questions are batched, each MUST be numbered (Q1, Q2, ...) and carry its own context and options in its own question fields; a batch SHOULD stay small, about 5 questions.

#### 06-ui-fields-must-carry-the-question-content

When asking through a question UI with separate fields (e.g. `vscode_askQuestions`), the agent MUST use this layout, the same one [refine-plan-mode](skills/refine-plan-mode/SKILL.md) uses, so the key question reads as the title and the details read as smaller context text:

| Field | Content | Limit |
|---|---|---|
| `header` | Short label naming the decision, e.g. "Gate 2" or "Session length" | 50 characters (12 when the host limits chips) |
| `question` | The key question to answer, as one sentence ending in "?", plus at most one short context clause | 200 characters |
| `message` | The context line, findings, current state, numbers and items to judge | no limit |
| option label / description | The option, and its consequences | label 1-5 words |

The `question` field MUST NOT carry summaries, lists, counts or the items to judge; those belong in `message`. When the host's question UI has no `message` field (e.g. Claude Code's `AskUserQuestion`), the agent MUST still keep `question` to the key question and at most one short context sentence, put the details in a chat summary written right before the call, and repeat in the option descriptions whatever the human needs to choose. The agent MUST NOT reduce the UI to a bare reference such as "Q1 (see above)" or to option labels without consequences, and SHOULD NOT repeat the question text itself in chat before the UI call. When several questions are batched in one UI call, each question's fields MUST hold only that question's own content; the agent MUST NOT place details of Q2 or later in the first question's fields.

#### 07-phase-gates-must-summarize-outcome

A phase-gate question (continue, re-run, add a comment) MUST summarize what the phase produced, any open risks or deferred items, and what each gate option will cause next, in a few lines.

#### 08-requests-for-more-context-must-be-re-explained

When the human answers with a request for clarification (e.g. "explain better") instead of choosing, the agent MUST re-ask the same question with expanded context, such as concrete file references, examples, or impact, and MUST NOT repeat the original wording.

#### 09-write-confirmations-extend-adapter-rules

Approval questions for external-system writes MUST follow [`agentme-edr-policy-127-external-system-adapter-skills.04-human-in-the-loop-before-mutations`](../application/127-external-system-adapter-skills.md#04-human-in-the-loop-before-mutations) and MUST also apply rules 03 and 06 of this policy.

#### 10-skills-must-reference-this-policy

A skill with HITL questions MUST reference this policy and apply rules 01, 03, 05, 06, 11 and 12 to its questions. Its `SKILL.test.md` (per [`agentme-edr-017`](017-skill-testing.md)) SHOULD contain an assertion that a decision question has a context line, option consequences, and a "(recommended)" prefix.

#### 11-questions-must-follow-compact-template

Every decision question SHOULD follow the template below and stay compact. A one-line title, a one-line context, and options of one or two sentences each are usually enough; longer text is justified only when the decision needs it:

```text
Q<n>: <title>
<context>
- A: (recommended) <option>. <consequences>.
- B: <option>. <consequences>.
```

One question offers 2-4 options. When one option is preferable, the agent SHOULD prefix it with "(recommended)" right after its letter; a separate recommendation line is not needed. The human MUST still make the decision; a recommendation MUST NOT be applied without the human's answer.

#### 12-all-skills-must-use-the-standard-question-layout

Every skill and agent that asks through a question UI MUST use the field layout of rule 06, including phase gates and approval questions. A skill MAY add stricter limits (shorter titles, word caps) but MUST NOT define a different field mapping, and MUST NOT put a phase summary or a list of items into the `question` field. A skill that restates the field mapping SHOULD cite this rule instead of copying the table.

### Example

Disallowed:

> Choose which option? A or B?

Allowed:

> **Q1: How long should a login session last?**
> `userstory-004.md` AC3 says sessions last 30 days, but `auth-spec.md` section 2.1 limits tokens to 24h with MFA.
> - A: 30 days, update the spec. Better UX; weakens MFA; needs security sign-off.
> - B: 24h limit, change AC3. Keeps security; users log in daily.
> - C: (recommended) 30 days on trusted devices only. Keeps MFA; about 3 extra days of work.

In a question UI with separate fields (rule 06), the fields of the allowed example are:

- `header`: "Session length"
- `question`: "How long should a login session last?"
- `message`: "`userstory-004.md` AC3 says sessions last 30 days, but `auth-spec.md` section 2.1 limits tokens to 24h with MFA."
- options: "30 days, update the spec" / "Better UX; weakens MFA; needs security sign-off", and so on.

With batched questions, every question uses its own fields.

Disallowed phase gate (the whole summary in the title field):

> `question`: "Gate 2: approve the included set? PRISMA: 449 found, 13 duplicates, 436 screened, 42 included. Top sources: ... Deviations: ..."

Allowed phase gate:

> `header`: "Gate 2" / `question`: "Approve the 42 included sources and move to reading?" / `message`: "PRISMA: 449 found, 13 duplicates, 436 screened, 42 included. Top sources: ... Deviations: ..."

Disallowed in a batched UI call:

> Q1 message: "Context for Q1. Q2: ... Q3: ... Q4: ..." while Q2-Q4 only show bare titles.

## References

- [`agentme-edr-017`](017-skill-testing.md) - Skill testing
- [`agentme-edr-127`](../application/127-external-system-adapter-skills.md) - External system adapter skills
