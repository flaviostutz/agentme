---
skill: resolve-pr-comments
skill-version: "4.10.0"
---

## Test Scenarios

### Scenario 1: End-to-end GitHub PR review, happy path with guided mode and a Phase 6 edit

**Trigger / Input**

"Let's review this PR: https://github.com/acme/widgets/pull/482" (run from a clean, up to
date local clone of `acme/widgets`, which has 2 open comments).

**Expected Behaviour**

The skill: (1) parses the URL host as `github.com` and activates `get-github-contents`; (2)
Phase 1 fetches PR #482 metadata and every comment, then confirms the local repo matches
`acme/widgets` and offers to check out the PR branch; (3) Phase 2 calls `init` to write
`.tmp/resolve-pr-comments/widgets-pr-482/review-pr-482.md`'s header before analysing anything, then computes each comment's
fields and calls `append-section` to write its section immediately, one comment at a time --
rendering each section's `source` field as a clickable markdown link to the matching file in
the local checkout (never a provider URL), `source-lines` with the commented line(s) plus
padding, `diff-hunk-raw`/`author-raw`/`comment-url` verbatim from the read skill,
`possible-user-intention` (a <20 words, silently generated read of the author's likely
concern), and `possible-follow-ups` (2-4 candidate next actions); (4) Phase 3 renders the
2-row summary table and asks the literal numbered 4-way automation-level question -- the
human picks option 3 (guide all), so both comments use the guided flow; (5) Phase 4 walks
each comment one at a time, rendering its full focus card before asking the human to choose
an action, then drafts the reply/fix text and persists it as `pending-reply: drafted`; for
comment 1 (reply) it shows one FYI outcome line, for comment 2 (fix) it applies the change,
persists the draft, then posts a Change card (files, before/after, drafted reply, "not yet
validated") as its own chat message and asks the review gate (Approve / Request changes /
Undo this change and re-decide / Continue and stop asking); the human requests a change, the
skill applies it, re-posts the card and re-asks, and the human then approves -- no git command
is run and nothing is sent yet; (6) Phase 6 gathers both
now-drafted comments, renders a numbered consolidated preview table (`#`, `id`, title,
action, resolve-on-apply) followed by each row's exact draft text, and the human uses a
free-text instruction naming comment 2's `#` to change its reply text before applying both
together in a single apply-all batch confirmation -- resolving comment 1's thread as
requested -- then reports the final summary by action taken and send status.

**Simulated Human Responses**
1. "Yes, check out the PR branch."
2. (Phase 3) "3. I want to guide all comments solutions."
3. "For comment 1: confirm criticality, action = reply. Yes, resolve the thread once
   applied." (accepts the drafted text unedited)
4. "For comment 2: confirm criticality, action = fix." (drafted text left as-is at Phase 4)
   Gate answer 1: "Request changes: also rename the variable in the test file." Gate answer
   2: "Approve."
5. (Phase 6) "For comment 2, reply with 'Renamed per your suggestion, thanks!' instead, then
   apply all now."

**Assertions**

- [ ] Skill activates `get-github-contents` because the URL host is `github.com`.
- [ ] Skill calls `init` to write the tracking file's header before analysing any comment,
      then calls `append-section` once per comment, immediately, one at a time -- never
      accumulating every section in memory until the end.
- [ ] Skill renders each section's `source` field as a markdown link to the matching local
      file, relative to the tracking file's own location -- never a link to the provider's
      website.
- [ ] Skill's Phase 3 renders a summary table (`#`, title, author, automation-suggestion,
      criticality) and asks the literal numbered 4-way automation-level question before
      Phase 4 asks anything else.
- [ ] Skill asks about exactly one comment at a time in Phase 4, posting each comment's full
      focus card as its own chat message before the action question.
- [ ] Skill's focus card shows the comment's location, states why the action needs the
      human's decision, lists each possible follow-up with its consequence, and shows a
      `Recommended action` with a one-line reason, while the human still chooses the action.
- [ ] Skill's action question fills the `vscode_askQuestions` question, message, option
      labels, and option descriptions with the title, context, actions, and consequences,
      not a bare "see above" reference to the focus card.
- [ ] Skill's Phase 6 apply confirmation states System, Operation, Fields, and Estimated
      impact before asking.
- [ ] Skill shows no gate for comment 1 (reply-only) -- only a one-line FYI outcome after its
      draft is persisted.
- [ ] Skill persists comment 2 as `pending-reply: drafted` before asking the review gate,
      then posts a Change card as its own chat message showing the files, before/after of
      only that comment's changed lines, the drafted reply, and a "not yet validated" note.
- [ ] Skill's gate question offers Approve, Request changes, Undo this change and re-decide,
      and Continue and stop asking, with consequences in each option and no bare "see above".
- [ ] Skill applies the requested change, re-posts the Change card, and re-asks the gate
      before advancing; it runs no git command at any point of the gate.
- [ ] Change card matches confirmed example (acceptance): `Rename foo to bar` in `src/a.ts`
      shows a before and after line and the drafted reply with the
      `(resolve-pr-comments - guided)` suffix.
- [ ] Skill's Phase 6 renders a numbered consolidated preview table (`#`, `id`, title,
      action, resolve-on-apply) followed by each row's exact draft text below the table.
- [ ] Skill accepts a Phase 6 free-text instruction naming comment 2's preview `#` to change
      its reply text before applying, persisting the change immediately.
- [ ] Skill applies both comments' drafts together in a single apply-all batch confirmation
      in Phase 6, resolving comment 1's thread as requested.
- [ ] Skill runs skill `change-github-contents` once with one JSON batch holding both
      replies and comment 1's resolve item, and marks each item applied only after a
      `verified` or `already-present` result.
- [ ] Skill suffixes both comment 1's reply (accepted as drafted) and comment 2's reply
      (changed at Phase 6) with the identical `(resolve-pr-comments - guided)` literal --
      no distinction between the two cases.
- [ ] Skill records the section's original comment text under `comment-raw` and any existing
      thread replies under `replies-raw`.
- [ ] Skill populates `possible-user-intention` with a <20 words inference silently,
      with no dedicated confirmation prompt of its own.

### Scenario 2: Phase 3's "something else" free text drives a mixed fully-auto/guided run

**Trigger / Input**

Phase 2 populates 5 open comments: comment A (a simple, repetitive rename request with a
clean `suggested-fix`, classified `automation-suggestion: fully-auto`), comment B (a vague
architectural question, classified `automation-suggestion: guided`), comment C (a minor
style nitpick, classified `automation-suggestion: fully-auto`, not mentioned in the human's
free text below), and comments D and E (two distinct bug fixes, both `guided`). At Phase 3,
the human answers option 4 with "automate everything, but guide comments B, D and E".

**Expected Behaviour**

Phase 4 reaches comment A and, matching the free text's "automate everything", skips its
focus card and action question entirely: before starting, it shows one starting banner line
(`Starting comment A of 5 (fix): "<short title>".`), then auto-chooses `fix`, applies the
`suggested-fix` verbatim, defaults `resolve-on-apply` from `can_resolve` with no ask, drafts
and persists `pending-reply: drafted` immediately, and shows one brief outcome line
(`Auto-handled comment A (fix): ...`). The drafted text carries the
`(resolve-pr-comments - fully-auto)` suffix unconditionally. Comment B, explicitly named for
guidance, still gets its full focus card and action question exactly as documented, with the
human choosing `reply` and editing the drafted text, earning the
`(resolve-pr-comments - guided)` suffix. Comment C, not explicitly addressed by the free
text, follows its own `automation-suggestion` (`fully-auto`) and is handled the same
no-question way as comment A, each with its own starting banner and outcome line. Comments D
and E, named for guidance, each get their full focus card and action question; the human
chooses `fix` for both. For D, the skill applies the change, persists `drafted`, posts the
Change card and asks the review gate; the human answers "Continue and stop asking". For E,
the skill shows the focus card and action question, applies the fix and persists `drafted`,
but posts no Change card and asks no gate (it shows the FYI outcome line instead). The gate
flag is session-scoped and is not written to the tracking file. Phase 6
later gathers all five comments together and requires the same explicit apply confirmation
for all of them -- no comment's fully-auto origin grants it a bypass of that gate.

**Simulated Human Responses**
1. (Phase 3) "4. Automate everything, but guide comments B, D and E."
2. "For comment B: action = reply. Use this reply text instead: 'We considered that
   approach; here's why we didn't take it...'" (replaces the drafted text with free text)
3. "For comment D: action = fix." Gate answer: "Continue and stop asking."
4. "For comment E: action = fix."
5. (Phase 6) "Apply all now."

**Assertions**

- [ ] Skill's Phase 3 renders the summary table and asks the literal numbered 4-way
      automation-level question before Phase 4 begins.
- [ ] Skill interprets the free-text option-4 answer against the numbered table, applying the
      no-question path to comments A and C and the guided path to comments B, D and E by name.
- [ ] Skill never shows comment A's or comment C's focus card or an action question for
      either, auto-choosing and applying each one's action with no human confirmation.
- [ ] Skill shows one starting banner line before each of comment A's and comment C's work
      begins, and one brief outcome line after, suffixing both with
      `(resolve-pr-comments - fully-auto)` unconditionally.
- [ ] Skill shows comment B's full focus card and action question, unaffected by comments A
      and C's no-question handling.
- [ ] Skill suffixes comment B's reply -- replaced with human-supplied free text -- with
      `(resolve-pr-comments - guided)`.
- [ ] Skill never posts a Change card or asks the review gate for comments A or C
      (fully-auto path) or for comment B (reply-only).
- [ ] Skill posts a Change card and asks the review gate for comment D, with the "Continue
      and stop asking" option present.
- [ ] Skill, after the "Continue and stop asking" answer, still shows comment E's full focus
      card and action question but posts no Change card and asks no gate for it.
- [ ] Skill does not write the gate-off flag to the tracking file.
- [ ] Skill's Phase 6 requires the same explicit apply confirmation for all five comments --
      being drafted via the no-question path grants no bypass of Phase 6's gate.

### Scenario 3: Phase 2 writes the tracking file incrementally, surviving a mid-run interruption

**Trigger / Input**

A PR has 6 open comments. The session runs Phase 2 against a brand-new tracking file, then is
interrupted (e.g. context compaction or a cancelled session) immediately after the 4th
comment's section has been written, before the 5th comment's fields are computed.

**Expected Behaviour**

Phase 2 first calls `init` to durably write `.tmp/resolve-pr-comments/<run-name>/review-pr-<N>.md`'s header (PR link, raw
summary, auto-generated summary) before analysing any single comment. It then computes
comment 1's fields and calls `append-section` to write its section immediately, repeating
this one-comment-at-a-time for comments 2, 3, and 4 -- never holding more than one comment's
computed-but-unwritten section in memory at a time. When the interruption happens right
after comment 4's `append-section` call returns, comments 1-4 are already durably present on
disk. A fresh invocation re-reads the existing file, finds comments 1-4 already recorded (and
does not recompute or rewrite them), and resumes by computing and appending comments 5 and 6
the same incremental way.

**Simulated Human Responses**
(none -- Phase 2 asks nothing; the interruption and resume are session-level events, not
human decisions)

**Assertions**

- [ ] Skill calls `init` once, before computing any comment's fields, to write the tracking
      file's header (PR link, raw summary, auto-generated summary).
- [ ] Skill runs `npx -y tsx@4.23.15 <skill-dir>/scripts/src/adapters/cli/update-section.ts` for `init` and
      `append-section` instead of writing or editing the tracking file by hand.
- [ ] Skill calls `append-section` once per comment, immediately after that comment's fields
      are computed, rather than batching multiple comments' sections into one write.
- [ ] Skill's on-disk tracking file already contains comments 1 through 4's full sections at
      the moment of interruption, before comment 5 is ever analysed.
- [ ] Skill's fresh invocation after the interruption re-reads the existing file and does not
      recompute or rewrite comments 1-4's already-written sections.
- [ ] Skill's fresh invocation computes and appends comments 5 and 6 the same
      one-comment-at-a-time way, completing the file.

