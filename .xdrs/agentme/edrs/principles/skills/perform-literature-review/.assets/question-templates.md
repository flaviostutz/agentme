# Question templates

Templates for every question this skill asks, in the field layout of [`agentme-edr-003`](../../../003-hitl-question-content.md) rules 06 and 12: `header` is a short label, `question` holds only the key question, and `message` holds the details shown as smaller context text. Replace `<...>` with real values taken from script output. When the host UI has no `message` field, write the message text as the chat summary right before the call.

Every gate also accepts free text for corrections.

## Phase 1: protocol round

| Field | Content |
|---|---|
| header | `Preset` |
| question | `Which review depth should be used for <topic>?` |
| message | `<budget-get result>; a <preset> run needs about $<estimate>.` |
| options | `(recommended) Standard`: ~25 sources, 1 snowball round, top 8 in full, <4000 words. / `Quick`: ~10 sources, no snowball, top 3 in full, <2500 words. / `Deep`: ~50 sources, 2 rounds, top 12 in full, <5000 words. |

Ask grey literature (`Grey lit`), years and languages (`Scope`) and seeds (`Seeds`) as separate questions in the same round, each with its own fields.

Broad topic (narrow or landscape):

| Field | Content |
|---|---|
| header | `Mode` |
| question | `Narrow the topic or map the landscape?` |
| message | `"<topic>" matches about <count> works; one review cannot weigh them fairly.` |
| options | `(recommended) Landscape mode`: maps the field from reviews, then proposes child reviews. / `Narrow to "<question A>"`: one focused review, faster. / `Narrow to "<question B>"`: deep evidence on one mechanism. |

## Gate 1: protocol

| Field | Content |
|---|---|
| header | `Gate 1` |
| question | `Approve this protocol and start searching?` |
| message | `Question: <PCC question>. Preset <preset>, grey literature <yes/no>, years <range>, languages <list>. Include: <criteria>. Exclude: <criteria>. Searches: <Q1..Qn>. Cost about $<estimate> of $<remaining>.` |
| options | `(recommended) Continue to Phase 2`: run the searches, screen, snowball and score. / `Re-run Phase 1`: revise the question, criteria or searches. |

## Gate 2: included set

| Field | Content |
|---|---|
| header | `Gate 2` |
| question | `Approve the <n> included sources and move to reading?` |
| message | `PRISMA: <identified> found, <duplicates> duplicates, <screened> screened, <included> included. Top sources: <S-id author year, ...>. Gaps: <gaps>. Deviations: <cap or target overruns>.` |
| options | `(recommended) Continue to Phase 3`: full text, notes, appraisal, concept framework. / `Trim to ~<target>`: keep the best-scored source per item. / `Re-run Phase 2`: add searches or a snowball round. |

## Paywall and missing abstracts (Phase 3, one question)

| Field | Content |
|---|---|
| header | `Paywalled` |
| question | `Provide documents for <n> sources without readable full text?` |
| message | `No open-access copy converted: https://doi.org/<doi> (S<n> <author year>), ... No abstract either: https://doi.org/<doi> (S<n>), ...` |
| options | `(recommended) Skip all`: abstract-only reading; sources without an abstract are excluded as no-access. / `I will provide files`: type paths with S-ids; each is converted to Markdown. / `Skip some`: name the ones to skip. |

## Gate 3: concept framework

| Field | Content |
|---|---|
| header | `Gate 3` |
| question | `Approve these <n> items and move to writing?` |
| message | `<C-id name (category, label from consensus)>, ... Coverage: <supporters per item>. Child proposals: <none or list>.` |
| options | `(recommended) Continue to Phase 4`: consensus, findings, discussion, references, ratio check. / `Re-run Phase 3`: add, merge or split items. |

Child proposal (one question per proposal):

| Field | Content |
|---|---|
| header | `Child C<n>` |
| question | `Run a child review on <item> before writing?` |
| message | `<why it is central and under-covered: supporters, abstract-only share, inaccessible key works>.` |
| options | `(recommended) Yes, <preset> child review`: question "<child question>"; this review pauses until it finishes. / `No child review`: keep the item with a limitation note. |

## Gate 4: final review

| Field | Content |
|---|---|
| header | `Gate 4` |
| question | `Accept the final review?` |
| message | `<n> sources, <words> words. Verdicts: <established items>; contested: <items>; marginal: <items>. Quality: <one line>.` |
| options | `(recommended) Keep in run folder`: nothing else is saved. / `Save a copy`: type the destination path. |

Ask deferred items (`Deferred`) and `.work` cleanup (`Cleanup`) as separate questions in the same round.

## Budget exhausted

| Field | Content |
|---|---|
| header | `Budget` |
| question | `How should the review continue now that today's OpenAlex budget is used up?` |
| message | `Remaining $<remaining>; reset in <hours> h. The node is paused at phase <n>.` |
| options | `(recommended) Store a free key`: run make setup-secrets in get-openalex-contents, then resume. / `Resume after the reset`: the graph keeps all progress. / `Stop here`: the node stays paused. |
