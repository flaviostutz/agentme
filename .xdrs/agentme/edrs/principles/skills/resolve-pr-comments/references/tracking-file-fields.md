# Tracking file fields and template

Used by Phase 2. Read this before computing any comment's fields or appending its section. Rule numbers 8-19 below are Phase 2 rules of `SKILL.md`; "rule 4" and "rule 15" refer to Phase 2 rules in that same list.

## Field rendering rules

8. Render `source` as a markdown link to the matching local file, never a provider URL: link
   text `<file>:<line-start>-<line-end>`, target that same path relative to the tracking
   file's location (always one level below the repo root established in Phase 1) with a
   `#L<line-start>-L<line-end>` fragment, e.g. `../lib/src/foo.ts#L12-L18`. No `path`/`line`
   (a general comment) -- render `(PR conversation)` as plain text instead.
9. Render `source-lines` as a fenced code block: the commented line(s) padded +-3 lines (a
   range gets that same padding on both ends), each line prefixed with its absolute line
   number, language tag inferred from the extension when unambiguous. Always show the full
   padded range verbatim, never capped. Recomputed fresh each sync while still `none`; frozen
   once `drafted`/`applied` (rule 4).
10. `source-lines` renders `(PR conversation)` under the same no-`path`/`line` condition as
    `source`. Three further cases render a clear unavailable note instead of code: local repo
    not checked out to the PR's head branch (Workspace & Repo Validation step 6/7) ->
    `(source unavailable -- local repo is not checked out to the PR branch)`; file deleted or
    line no longer resolves -> `(source unavailable -- file or line changed since the
    comment was made)`; file binary/unreadable -> `(source unavailable -- binary or
    unreadable file)`.
11. Render `diff-hunk-raw` verbatim from the read skill's `diff_hunk` (the original review
    diff hunk), fenced like `source-lines`; `(PR conversation)` when not file/line-scoped.
    Unlike `source-lines`, this comes from the read skill, not the checkout, so none of rule
    10's three unavailable cases apply -- always available. Set once at creation, never
    recomputed.
12. Render `author-raw` verbatim from the read skill's `author`, or `unknown` when null/empty
    (e.g. a deleted account). Set once at creation, never recomputed.
13. Render `comment-url` verbatim from the read skill's `url` (a permalink to the provider's
    web UI). Set once at creation, never recomputed.
14. Render `possible-user-intention`: an AI-authored, <20 words inference of why the
    author raised this and what they may be worried about, reasoned from `comment-raw` plus
    the whole `replies-raw` thread, grounded by `source-lines` when it resolves to real code.
    Stay within that worry/concern framing -- leave blank or minimal when there's no real
    concern to surface (e.g. `type: praise`), and never speculate about the commenter's
    competence or character (same tone as "AI-generated tone" in [question-and-write-rules.md](question-and-write-rules.md)). No
    dedicated Phase 4 confirmation; recomputed fresh each sync while still `none`, same
    freeze rule as rule 4.
15. Render `possible-follow-ups`: 2-4 short candidate next actions (e.g. "reply explaining
    X", "mark won't-fix: Y", "fix: rename the variable"), each implying
    `reply`/`wontfix`/`fix` and hinting at fix complexity. Reason about every still-undecided
    comment together in one pass so criticality and follow-ups stay calibrated relative to
    each other, not scored in isolation. If `source-lines` shows the concern already resolved
    (e.g. a later commit fixed it but the thread wasn't closed upstream), offer that as a
    candidate instead of more work. When a `suggested-fix` exists, weight candidates against
    its `suggested-fix-assessment` rather than proposing a generic fix -- e.g. "fix: apply
    the suggested change as-is" for `accept-as-is`, "fix: apply an evolved version" for
    `evolve-with-changes`. Same recompute/freeze cadence as rule 4.
16. Render `suggested-fix`/`suggested-fix-assessment`: search `comment-raw` and every
    `replies-raw` entry for a fenced block labeled `suggestion` (GitHub's native
    inline-suggestion syntax), extracting its code verbatim as `suggested-fix`; "(none)" when
    absent (other language tags never count). When not "(none)", set
    `suggested-fix-assessment` to one of `accept-as-is`/`evolve-with-changes`/
    `not-recommended` with a short rationale; blank otherwise. Same recompute/freeze cadence
    as rule 4.
17. Render `automation-suggestion`: `fully-auto` when the comment is obvious, simple,
    low-risk, repetitive, PR-aligned, and either carries a clear instruction or an
    `accept-as-is` `suggested-fix-assessment`; `guided` when vague, needs discussion, or
    proposes a large/deviating change (`not-recommended` or complex `evolve-with-changes`
    also pulls toward `guided`). Default `guided` whenever signals conflict or are ambiguous
    -- a safety-first bias matching this skill's HITL philosophy. Same recompute/freeze
    cadence as rule 4.
18. Render `similar-to`: every other open comment's `id` that is a near-duplicate of this
    one (e.g. the same bot nitpick across many files), computed in the same pass as rule 15
    so clustering, criticality, and `automation-suggestion` are calibrated together, not
    comment-by-comment; the latter two are shared identically across a cluster (conflicting
    member signals default the whole cluster to `guided`, per rule 17). Once any member
    reaches `drafted`/`applied`, membership freezes -- a later similar comment is flagged
    against that cluster but decided fresh, never retro-joining it. At very large comment
    counts, treat both fields as advisory, not authoritative.
19. A section already on disk with the pre-2.0 `pending-reply: reply` or `reply-resolved`
    value is normalized to `drafted` on this sync (setting `resolve-on-apply: true` for the
    old `reply-resolved` value), rather than flagged as malformed.

Fields suffixed `-raw` (`comment-raw`, `replies-raw`, `author-raw`, `diff-hunk-raw`) hold data
exactly as the read skill returned it, never altered by this skill's reasoning. `comment-url`
is the one exception to "never a provider URL" elsewhere in this skill, so the human can open
the original comment directly. Unsuffixed inferred fields (`type`, `possible-user-intention`,
`criticality`, `possible-follow-ups`, `suggested-fix-assessment`, `automation-suggestion`,
`similar-to`) and derived fields (`source-lines` from the checkout; `suggested-fix` parsed
from `comment-raw`/`replies-raw`) are this skill's own output.

## Tracking file template

One section per open comment:

```markdown
### <short title, <10 words>
id: <kind>/<numeric-id>
status: open|resolved|wontfix|closed
source: [<file>:<line-start>-<line-end>](../<file>#L<line-start>-L<line-end>)
source-lines: |
  <fenced code block, line-numbered, language tag inferred from the file extension>
diff-hunk-raw: |
  <original review diff hunk verbatim from the read skill, or "(PR conversation)">
suggested-fix: |
  <verbatim code from a fenced suggestion block, or "(none)" if none found>
author-raw: <comment author, verbatim, or "unknown">
comment-url: <permalink to the comment on the provider's web UI>
type: nitpick|question|issue|suggestion|discussion|praise|thought|chore|other|information
possible-user-intention: <short inference of the author's likely worry/motivation (<20 words), or blank>
suggested-fix-assessment: <accept-as-is|evolve-with-changes|not-recommended, with a short rationale, or blank>
criticality: critical|high|medium|low
automation-suggestion: fully-auto|guided
similar-to:
  - <id of another near-duplicate comment, list empty if none>
comment-raw: |
  <full original comment text, verbatim>
replies-raw:
  - <author>: <reply 1>
possible-follow-ups:
  - <candidate next action 1>
action: reply|wontfix|fix
resolve-on-apply: true|false
pending-reply: none|drafted|drafted-unverified|applied
reply-draft: |
  <drafted text pending an apply/sync action, empty until Phase 4 drafts one>
```
