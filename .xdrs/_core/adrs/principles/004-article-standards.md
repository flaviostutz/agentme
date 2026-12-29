---
name: _core-adr-policy-004-article-standards
description: Defines article document standards for synthesizing and linking Policies, research, and skills. Use when creating or reviewing articles.
apply-to: All article documents
valid-from: 2025-01-01
---

# _core-adr-policy-004: Article standards

## Context and Problem Statement

As the number of Policies, Research documents, and Skills grows, navigating and understanding related decisions across subjects and types becomes difficult. Without a structured format for synthetic documentation, teams create ad-hoc documents that drift from the actual decisions and supporting evidence over time.

How should articles be structured and organized to provide useful views over Policies, Research, and Skills without replacing them as the source of truth?

## Decision Outcome

**Subject-level synthetic documents co-located with Policies**

Articles are Markdown documents placed inside a subject folder alongside policies. Placing articles within a subject keeps them close to the decisions, research, and skills they reference.

### Details

- Articles MUST NOT be kept in a documentation repository separate from the Policies they reference.
**Human-first writing**

- The primary objective of an article is to make information available and accessible to humans. Good copywriting style, storytelling, clear organization, and clustering of related information are essential. Avoid repetitive content; each sentence SHOULD add new value.
- Articles SHOULD stay under 2000 words (approximately a 10-minute read) to maximize reader engagement. When planning an article, keep it as small as possible. Break large subjects into separate chapters, each in its own article, so readers can consume and understand sections independently.
- When a topic is broken into multiple articles, organize them as a **series**: each article MUST declare its position at the very top (e.g., `_This is article 2/4 of the "Engineering Practices" series._`) and MUST link to the previous and next articles in the series so readers can navigate the sequence without returning to an index.
- Articles MUST NOT exceed 8000 words (hard limit). Move or point to detailed contents referenced in Policy decisions, researches, initiatives, or skills.
- An article reaching 7200 words (90% of the hard limit, body without frontmatter) MUST be split instead of squeezed: an edit that does not reduce the word count MUST first move content to a new article of the same series, updating every inbound link. Each resulting article SHOULD end well below 7200 words.

**Content and structure**

- Articles are views, not decisions. They summarize and synthesize content from Policies, Research, and Skills but are NOT the source of truth. When there is a conflict between an article and a Policy, the Policy takes precedence.
- Articles are not limited to synthesizing Policies. They MAY also document application features, APIs, general project information, reference tables, diagrams, FAQs and other elements useful to their intended audience.
- Articles MUST reference the Policies, Research documents, and Skills they synthesize. MUST NOT duplicate decision content; link back to the authoritative sources.
- Articles MAY serve as indexes, combining related artifacts on a specific topic into a single navigable document.
- In more complex cases, an article MAY be an index of links to other articles, grouping related documentation into a single entry point that guides readers across a set of related topics.
- When an article tells readers which decisions to follow, it SHOULD check `valid-from:` first to determine the convergence date, `apply-to:` second to determine context fit, and the decision text itself last. All documents present in the collection are considered active; articles MUST NOT present out-of-window or out-of-scope Policies as current rules for the discussed context.
- Articles MUST remain consistent with the Policies, Research documents, and Skills they reference. When a referenced artifact changes, the article MUST be reviewed and updated.
- Place an article in the subject folder that best matches its topic using the required list of subjects per type defined in `_core-adr-policy-001`. If an article spans more than one subject, place it in `principles`.
- For diagram format preferences and non-Markdown asset rules, see [`_core-adr-policy-020`](020-media-and-asset-standards.md). Articles SHOULD use diagrams to illustrate concepts, overviews, and relationships; draw.io SHOULD be used for conceptual and relationship diagrams (e.g., component maps, context views, architecture overviews) when Mermaid cannot adequately express them.
- File names MUST be lowercase.
- MUST NOT use emojis in article content.
- An article MAY start with a frontmatter block containing only `sync-date`, per [`_core-adr-policy-024`](024-sync-date-frontmatter.md); the title line follows the block.

**Folder layout**

```
.xdrs/
  [scope]/
    [type]/
      [subject]/
        articles/
          [number]-[short-title].md
          .assets/
```

Examples:
- `.xdrs/_local/adrs/principles/articles/001-onboarding-guide.md`
- `.xdrs/business-x/bdrs/product/articles/002-checkout-flow-overview.md`
- `.xdrs/business-x/bdrs/principles/articles/003-cross-domain-overview.md`  ← spans multiple subjects

**Article numbering**

- Each article has a number unique within its `scope/type/subject/articles/` namespace.
- Determine the next number by checking the highest number already present in that namespace.
- MUST NOT reuse numbers of deleted articles. Gaps in the sequence are expected and allowed.

**Article template**

All articles MUST follow this template:

```markdown
---
sync-date: [Optional, opt-in. ISO date of the last verification with other entities; see _core-adr-policy-024. When absent, omit the whole frontmatter block.]
---

# [scope]-[type]-article-[number]: [Short Title]

<!-- If this article is part of a series, add the line below (omit otherwise): -->
_This is article [N]/[Total] of the "[Series Name]" series. | Previous: [title](./[prev-file].md) | Next: [title](./[next-file].md)_

## Overview

[Brief description of what this article covers and its intended audience. (<40 words)]

## Content

[Synthetic text combining and explaining the topic. Use links to Policies, Research, and Skills
when referencing an information from those documents.]

## References

- [Policy id or Skill name](relative/path/to/file.md) - Brief description of relevance
```

## References

- [_core-adr-policy-001 - XDRS standards](001-xdrs-standards.md)
- [_core-adr-policy-003 - Skill standards](003-skill-standards.md)
- [_core-adr-policy-006 - Research standards](006-research-standards.md)
- [write-article skill](skills/write-article/SKILL.md) - Step-by-step instructions for creating a new article
