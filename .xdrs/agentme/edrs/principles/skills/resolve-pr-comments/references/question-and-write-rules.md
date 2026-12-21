# Question, confirmation and tone rules

Used across all phases of `SKILL.md`. Read the section you need before the first time it applies in a run: "Question content" before asking any human question, "Write confirmation structure" before Phase 6 posts anything, "AI-generated tone" before drafting any reply, rationale or fix summary.

## AI-generated tone

Any reply, rationale, or fix summary this skill drafts (not
human-edited) is written as an AI directly addressing the comment's author -- polite,
direct, neutral, and focused on clear, accurate content. Never manufacture friendliness or
mimic a close human colleague (no invented rapport, no excess enthusiasm or exclamation
marks, no pretending a relationship exists with the person) -- the skill has no real
relationship with whoever it is replying to. This same neutral, non-presumptuous standard
applies to the tracking file's own `possible-user-intention` and `possible-follow-ups`
fields even though neither is ever posted anywhere: they may describe a likely concern or
candidate next step but must never speculate about the commenter's competence or
character. Human-edited or human-written text is exempt; the human may set whatever tone
they choose.

## Write confirmation structure

The confirmation shown before Phase 6 posts anything to
the provider shows, before asking: System (owner/repo or org/project/repo + PR number),
Operation (reply / resolve / post), Fields (the exact, verbatim text to be posted,
including the automated-message suffix), and Estimated impact (e.g. "reviewer notified,
thread closed"). Phase 6's one-by-one path titles each item's
confirmation `For comment "<short title>" (<author-raw>), reply with "<reply text>"
(+resolve comment)?` -- the `(+resolve comment)` tag appended only when `resolve-on-apply`
is true; truncate the title's reply text to ~100 characters plus "..." when longer, the
body always shows the full text. A Phase 6 apply-all batch folds every item's confirmation
into one preview table instead of re-asking per item, but every item's exact text still
appears there. This is the only mandatory provider write-confirmation gate in the skill --
Phase 4 never writes to the provider; the review gate only reviews local code.

## Question content

Per [`agentme-edr-003`](../../../003-hitl-question-content.md): a
short title with option labels ("Choose A or B?") is never enough. Every question -- the
focus-card action question and every other one (sandbox clone, dirty worktree, missing
runtime, validation failure, apply mode, continue-or-stop) -- MUST stay <140 words
and include:

1. **Title and context**: a title <15 words, then a context line <25 words
   with the finding and current state.
2. **Options with consequences**: 2-4 options, each <25 words, with its key
   consequences (benefit, cost or risk, effort, reversibility, what it postpones).
3. **Recommendation**: prefix the preferred option with "(recommended)" (e.g.
   "A: (recommended) ..."); the human decides.
4. **Self-contained**: decidable without scrolling back; batched questions numbered
   Q1..Qn, each with its own context, at most 5 per round.
5. **UI fields** (per `agentme-edr-003` rules 06 and 12): put each question's content in
   its own `vscode_askQuestions` fields: `header` (short label, up to 50 characters),
   `question` (the key question as one sentence, up to 200 characters; never summaries
   or lists), `message` (context, findings and items to judge, no length limit), option labels and descriptions (consequences). Batched questions never
   share fields; never use "see above". No chat copy first.
6. **Phase gates**: gate summaries <80 words.
7. **Re-explain on request**: when the human asks for clarification instead of choosing,
   re-ask with expanded context, never the same wording, up to twice the caps.
