# Sandbox clone and comment record

Used by Phase 1 and the provider selection step of `SKILL.md`.

## Sandbox clone (Workspace & Repo Validation step 3)

Applies when the current directory is NOT a checkout of the PR's related repo (unrelated repo, no git work tree at all, or empty). Never proceed against it in place. Ask the human to confirm cloning the PR's *base* repository (not a fork/head repo) into a new, isolated sandbox at `<run>/.work/<repo-dir>` (named after the repo, under the run folder).

- Use a plain, standalone `git clone` -- never `git worktree add`, and never anything that touches the current directory's own `.git` -- so the sandbox gets its own independent `.git` with zero relationship to whatever is (or isn't) checked out here.
- Deleting `<run>/.work/<repo-dir>` (`rm -rf`) afterwards fully and cleanly removes it with no residue in either direction; nothing about the current directory's own git state is ever touched by creating or removing it.
- If `<run>/.work/<repo-dir>` already exists from a prior run against the same PR, reuse it (fetch + checkout) instead of re-cloning, so a `<run>/review-pr-<N>.md` from that earlier session is resumed rather than recreated.
- If the human declines the offer, stop -- there is no other override.
- Once created, this sandbox becomes the local repo root for the rest of the run (Phase 2 onward).

## Normalized comment record

Every comment record returned by the read skill has this shape, regardless of provider:

```
{
  id,            // "<kind>/<numeric-id>", kind is a read-skill-defined display label
  kind,          // shown to the human, e.g. "review-comment"; NEVER branch on this value
  status,        // "open" | "resolved" | "wontfix" | "closed", normalized by the read skill
  can_reply,     // bool
  can_resolve,   // bool
  path, line,    // nullable -- present for file/line-specific comments
  content,
  author,
  in_reply_to,   // nullable, pre-resolved by the read skill to the root/top-level comment id
  diff_hunk,     // nullable -- original review diff hunk, file/line-scoped comments only;
                 // read-skill-synthesized where the provider has no native equivalent
  url,           // permalink to the comment on the provider's web UI; best-effort
                 // synthesized when not natively returned
}
```

Only ever branch on `status`, `can_reply`, and `can_resolve` -- never on the provider-specific `kind` string. This is what keeps every phase provider-agnostic.
