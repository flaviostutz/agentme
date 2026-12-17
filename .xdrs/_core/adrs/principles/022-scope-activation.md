---
name: _core-adr-policy-022-scope-activation
description: Defines how installed scopes are listed in the root index, how consumers activate, narrow, or disable them with activation tags, how they mark imported scopes `read-only`, and when a scope becomes read-only because a dependency is missing, disabled, or invalid.
apply-to: All XDRS workspaces, scope authors, consumers, tools, and agents
valid-from: 2026-07-20
---

# _core-adr-policy-022: Scope activation

## Context and Problem Statement

Packages install scope folders into a workspace, but nothing guaranteed that every installed scope was listed in the root `index.md`. Scopes that were meant to be reused only through `extends:` were hidden from the root index, so agents could not discover them, and consumers had no way to switch off a scope they installed but did not want to apply. When a scope depended on another scope that was absent, the result was either a hard failure or silent misbehaviour.

How does a consumer control which installed scopes apply globally, which apply only through `extends:`, and which are ignored, while keeping every scope discoverable?

## Decision Outcome

**Every installed scope is listed once in the root index; the consumer controls activation with an inline activation tag next to the scope link, and the scope author declares intent with an `extends-only` frontmatter field that MUST be coherent with the tag.**

Policies of listed scopes apply globally by default. An activation tag narrows a scope to `extends-only` or turns it off with `disabled`; the `read-only` tag marks a scope whose content is authored in another workspace, so agents never edit it and lint skips it. Agents and lint rely only on the tags. Scopes whose dependencies are missing, disabled, or invalid become read-only; local scopes MUST NOT stay in that state. A sync command adds newly installed scopes to the root index mechanically, and tags imported scopes `read-only` (rules 10 to 14).

### Details

#### 01-root-index-completeness

Every scope folder under the XDRS root that contains an `index.md`, including scopes installed from external packages, MUST be linked exactly once from the root `index.md`. The `_local` scope MUST NOT be linked (see `_core-adr-policy-001`). A scope folder with no link, or a scope linked more than once, is invalid. Links that resolve to the same scope index (e.g. `./x/index.md` and `x/index.md`) count as the same link. Links inside fenced code blocks are ignored.

#### 02-global-applicability

Policies of a listed scope without an activation tag MUST be applied globally, narrowed by the scope `apply-to` and each policy `apply-to`. Meta-policies (local meta-policies, scope-type definition policies) and all content of core-type scopes are never applied globally; they govern authoring only (see `_core-adr-policy-010` Sections B and C). `_core` always applies globally.

#### 03-activation-tag-syntax

An activation tag is an inline code span placed immediately after a scope link on the same line, optionally separated by spaces or tabs, for example a link to `payments-ref/index.md` followed by `` `extends-only` ``. Allowed values are `extends-only`, `disabled`, and `read-only` (rule 14), lowercase only. A link MAY carry several tags, in any order, each at most once, for example `` `extends-only` `read-only` ``. A scope link line MUST NOT contain any other inline code: an unknown value, a repeated tag, or inline code placed elsewhere on the line is invalid. A tag on the next line is not a tag. `_core` MUST NOT carry `extends-only` or `disabled`; it MAY carry `read-only`.

#### 04-extends-only

Policies of a scope tagged `extends-only` MUST be applied only through the `extends:` chain of an active scope (one carrying neither `extends-only` nor `disabled`, including scopes tagged `read-only`, or `_local`). Reach is transitive: if A extends B and B extends C, both B and C apply to A. The root index position of a tagged scope never matters for conflict resolution; `extends:` precedence applies (see `_core-adr-policy-010.33-extends-content-precedence`). Skills, articles, research, and initiatives of the scope remain usable. Every `extends-only` scope MUST be reached by at least one active scope; reach only through a `disabled` scope does not count. Fix it by adding the scope to the `extends:` of an active scope or by tagging it `disabled`.

#### 05-disabled

All content of a scope tagged `disabled` MUST be ignored by agents: its policies, skills, articles, research, and initiatives are not applied, and nothing is inherited from it through `extends:` or `follows:`. The scope is still validated and MAY be edited; a disabled scope is exempt from the dependency causes of rule 06. Skills of a disabled scope that are symlinked into `.agents/skills` (see `_core-adr-policy-018`) stay loaded by tools and MUST be removed by the consumer.

#### 06-read-only-dependencies

A scope MUST be treated as READ-ONLY when it is tagged `read-only` (rule 14), or when a scope it follows or extends, or the scope that defines one of its scope types (including parent types), is missing, disabled, or invalid, or when it is an external scope and its own `index.md` is invalid. Content in a READ-ONLY scope MUST NOT be added, changed, or removed.

A scope tagged `disabled` is treated as not present, so it is exempt from every dependency cause above, whether the scope is local or external: it MAY follow or extend disabled, missing, or invalid scopes, or use a scope type defined only in disabled scopes. An enabled scope keeps all causes: it cannot extend or follow a disabled scope because it needs access to that scope. The exemption does not propagate along `extends:` chains.

- **Local scope** (not tagged `read-only`, including `_local` and disabled scopes): a read-only local scope is frozen and cannot be maintained, so each cause is invalid and MUST be fixed.
- **External scope** (tagged `read-only`): the scope is READ-ONLY by its tag; agents MUST tell the user when they skip a change because of it, naming the scope and that the fix belongs to its source repository.

#### 07-extends-only-field

A scope author MAY declare `extends-only: true` or `extends-only: false` in the scope index frontmatter. Only unquoted lowercase `true` and `false` are valid. An invalid value in a local scope MUST be fixed; in an external scope it makes the scope READ-ONLY and the value is treated as absent. `extends-only` (field `true` or tag) MUST NOT be used on `_core`, `_local`, or a core-type scope. Coherence: when the field is `true`, the root index link MUST carry the tag `extends-only` or `disabled`; when the field is `false` or absent, the consumer MAY add either tag (narrowing), and MUST NOT widen a scope beyond what the author declared. Agents MUST NOT use the field for activation (rule 08).

#### 08-agent-resolution

Agents MUST decide activation only from the root index tags, never from the `extends-only` field:

1. Skip scopes tagged `disabled`.
2. Apply scopes tagged `extends-only` only through the `extends:` chain of an active scope.
3. Apply all other listed scopes per rule 02.
4. Never edit READ-ONLY scopes: those tagged `read-only` (rule 14) or frozen by rule 06. When a request needs such an edit, skip it and tell the user, naming the scope and the cause.

#### 09-root-index-ownership

The root `index.md` is owned by the consumer: tools MUST NOT overwrite it, and packages that ship a root index SHOULD install it without overwriting an existing file, so activation tags and hand edits survive reinstalls. Tools MAY change it only as defined in rules 10 to 14. When any activation tag is used, the root index MUST contain this exact legend line: "Scopes tagged `disabled` MUST be ignored; `extends-only` scopes apply only via extends; `read-only` scopes MUST NOT be edited (see _core-adr-policy-022)". The previous legend line, without the `read-only` clause, is no longer valid.

#### 10-root-index-sync

Tooling MUST provide a command (`xdrs-core index [path]`) that adds every installed scope missing from the root index, creating the file from the packaged template when it does not exist. It MUST be idempotent and MUST NOT change existing order, tags, or hand-edited text, except for the additions of rule 14 (appending `read-only` tags and replacing the previous legend line by the current one). A scope is added as a block, which spans from its `###` heading to the next `---` line: the heading with the scope name, a one-line description from the scope index frontmatter `description` (sanitised to plain text), the scope link, the `extends-only` tag when the frontmatter field is `true`, the `read-only` tag when rule 14 detects the scope as read-only (adding the legend line of rule 09 when missing), and a `---` line. A scope already linked outside a block MUST NOT be added again (rule 01); the tool warns instead. A scope index without a valid single-line description gets only the heading and link, with a warning.

#### 11-root-index-sync-triggers

Tools that install, update, or remove scopes SHOULD run the sync after a successful run, and consumers MUST be able to opt out per invocation with `--index=false`. Scope packages MAY wire the sync into their own bin with the exported `registerIndexSync` API, or consumers MAY run it with a `postExtractCmd`. A failed automatic sync MUST make the invocation exit non-zero.

#### 12-root-index-ordering-and-cleanup

A new block MUST be inserted by scope type rank `core`, `reference`, `platform`, `standard`, after the last block of equal or lower rank and before the `_local` section; ties are alphabetical. A scope with several types takes its latest rank, and custom, `compiled`, and unranked types rank as `standard`. By default (`--cleanup-orphans=true`) the sync MUST also remove blocks whose scope folder or `index.md` is missing, legacy `[OTHER SCOPES HERE]` placeholders, empty sections, and duplicated `---` lines; it MUST skip this when no scope folder is found at all. `--regenerate` reorders existing blocks by the same ranking and adds missing descriptions, preserving tags and hand-edited text.

#### 13-root-index-word-cap

The root index MUST NOT exceed 2600 words. The sync MUST shorten the descriptions it manages (equal to the frontmatter description, or a prefix of it ending in `[...]`) evenly to at least 10 words each, recomputing them on every run. Hand-edited descriptions MUST NOT be touched but count toward the cap. When the cap cannot be met, the sync MUST fail and write nothing. Lint MUST report an error above the cap.

#### 14-read-only-tag

The `read-only` tag marks a scope whose content is authored in another workspace or repository and only imported here. It is orthogonal to the activation tags (rule 03), MAY be used on any listed scope including `_core` and core-type scopes, and is never used on `_local`, which is not listed.

- **Agents:** MUST NOT add, change, or remove content of a scope tagged `read-only`, and MUST decide it only from the tag, never from `.filedist.lock` (rule 08). Writing skills MUST NOT pick such a scope as target. The `review` skill applies its policies but does not audit its files or propose fixes there.
- **Lint:** MUST NOT check the content of a scope tagged `read-only` unless run with `--all`, which checks every scope. The root index itself (links, tags, legend) is always checked. Lint MUST NOT read `.filedist.lock`: the tag is the only signal.
- **Detection by the sync (rule 10):** the sync tags a scope when it has at least one file in the nearest `.filedist.lock` (searched from the folder holding the XDRS root upwards, with files resolved against each output dir) OR when its folder name matches a glob given with `--read-only=<globs>`. Globs are matched on the scope folder name, with a comma list or repeated flag whose commas inside braces are kept, and they only add. `--ignore-filedist[=true|false]` (default `false`) turns off the lock detection. An unreadable lock gives a warning, not a failure.
- **Append only:** the sync adds the tag to new blocks and to already listed links (after their existing tags), adds the legend line when missing, and replaces the previous legend line (rule 09). It never removes a tag; removing one is a manual edit of the root index, and the sync adds it again while detection still matches.
- **Flags in bins:** bins that wire the sync with `registerIndexSync` accept `--read-only=<globs>` and `--ignore-filedist` and forward them to the sync without passing them to filedist.

## References

- [_core-adr-policy-001 - XDRS standards](001-xdrs-standards.md) — root index and scope index frontmatter
- [_core-adr-policy-010 - Scope governance](010-scope-governance.md) — `extends:` (Section D) and root index ordering (Section E)
- [_core-adr-policy-011 - core scope type](011-core-scope-type.md) — core-type scopes and read-only companions
