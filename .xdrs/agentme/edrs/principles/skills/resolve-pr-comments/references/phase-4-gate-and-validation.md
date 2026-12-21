# Phase 4 review gate and batched validation

Used by Phase 4 of `SKILL.md`. Read the review gate section when a guided `fix`, or a guided `wontfix` with an inline code comment, changed local code. Read the batched validation section when a group boundary is reached (step 6).

## Review gate

Guided path only; never the no-question path, whose zero questions stay absolute. After a `fix`, or a `wontfix` with an inline code comment, changed local code and while the session's gate is on, run no git command and do:

1. Post a **Change card** as its own chat message: files touched, before/after of only
   this comment's changed lines (re-read from the files, so hand edits show), the drafted
   reply, and a "not yet validated" note. Show up to 5 files or ~150 changed lines in
   full; beyond that, per-file name and +/- counts and a pointer to the editor.
2. Ask the gate question (Question content in [question-and-write-rules.md](question-and-write-rules.md)), options in this order:
   - **Approve**: (recommended) advance to step 5.
   - **Request changes**: free text (any other free text counts too); apply, update and
     persist the draft, re-post the card and re-ask, uncapped.
   - **Undo this change and re-decide**: restore the original lines with your edit tools;
     if the code no longer matches, say so and ask. Reset the comment to
     `action`/`pending-reply: none` and return to step 3.
   - **Continue and stop asking**: approve and switch the gate off for the rest of the
     session (Phase 6 revisits included); session-scoped like Phase 3's choice, never
     persisted. Focus cards and action questions still apply.
3. A cluster decided once gets one gate for the combined change (Undo and Request changes
   cover all N members); a cluster reviewed individually gates each member.

An interrupted gate resumes as reviewed, since the comment is already `drafted` (step 1).

## Group-boundary batched validation

Once every comment in the group is triaged
(fix-actioned or left `none` by a skip -- scoped to only the still-`none` members on a
revisit pass) and the group holds at least one still-unsent `fix` reply, validate. A
group/cluster whose `fix` replies are ALL from the no-question path defers into one
combined run with every other such all-fully-auto group (uncapped); a group with at least
one guided `fix` reply validates immediately at its own boundary. Run the project's
build/lint/test per `AGENTS.md`. Re-validating a group across separate passes (e.g. a
revisit adds one more fix) is expected, not an error.

- **On success**: every held `fix` reply stays `pending-reply: drafted`, confirmed safe --
  sent only later, in Phase 6.
- **On failure, guided group** (>=1 guided `fix` reply): report plainly and ask how to
  proceed -- fix forward within the group, or fall back to validating each change in
  isolation (offered only after a batched run fails). A second consecutive failure removes
  "fix forward", leaving only isolate-and-validate or stop (hard cap of 2 attempts) --
  re-triggered every failure, never standing permission.
- **On failure, all-fully-auto group/batch** (every `fix` reply from the no-question
  path): never ask, revert, or isolate. Silently re-run the same validation once more
  unchanged. Retry success proceeds exactly as if it had passed the first time, no
  flag/note. Retry failure too (hard cap: 1 retry, 2 attempts total) leaves the changes
  applied, marks every `fix` reply `pending-reply: drafted-unverified`, shows one brief
  status line, and continues uninterrupted -- mode 1's zero questions during the fix
  process is absolute.
