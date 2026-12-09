# Source scoring (scoring-version 2)

The `score` script computes every number here. The agent never computes or overrides a score in chat (agentme-edr-005 rules 11-12). Any change to a constant needs a new `scoring-version`, and the Methods section of each review states the version used.

## Formula

```text
score = relevance x (0.45 x impact + 0.55 x quality)
quality = design level x venue factor
```

Raw citation counts are shown for context only. They never enter the score, because they favour old papers and large fields.

## Relevance (from screening)

| Screening relevance | Factor |
|---|---|
| core: answers the review question directly | 1.0 |
| peripheral: context, method or adjacent evidence | 0.6 |

Only sources whose latest screening decision is `include` are scored.

## Impact

| Case | Impact | Flag |
|---|---|---|
| Scholarly work with an OpenAlex `citation_normalized_percentile` | the percentile (0-1), which is normalized by field and year | |
| Published in this year or last year | 0.5 | `too-recent` |
| No percentile available | 0.5 | `no-impact-data` |
| Grey literature T1 | 0.8 | |
| Grey literature T2 | 0.5 | |
| Grey literature T3 | 0.2 | |

Grey literature tiers:

- **T1**: intergovernmental, standards and government bodies, such as IPCC, WHO, ISO, NIST and national statistics offices.
- **T2**: professional bodies, official vendor or project documentation, and established research institutes.
- **T3**: practitioner blogs, opinion pieces, talks and forums.

## Quality

Design level, set by the agent in `appraisal.json`. Before appraisal it is provisional (flag `provisional`): `review` works count as synthesis, other works as observational, and grey T1/T2/T3 as consensus/observational/opinion.

| Design | Level | Examples |
|---|---|---|
| synthesis | 1.0 | systematic review, meta-analysis, scoping review |
| consensus | 1.0 | consensus statement, assessment report, standard |
| experimental | 0.85 | randomized or controlled experiment |
| observational | 0.7 | cohort, survey, field measurement, empirical analysis |
| modelling | 0.65 | simulation, projection model |
| conceptual | 0.6 | theoretical, conceptual or methodological article: definitions, frameworks, guidelines, tutorials |
| qualitative | 0.5 | case study, interviews, ethnography |
| opinion | 0.25 | editorial, commentary, blog post |

Venue factor:

| Case | Factor | Flag |
|---|---|---|
| Grey literature (the tier already rates authority) | 1.0 | |
| Peer-reviewed in a venue that is core, in DOAJ or in a curated list | 1.0 | |
| Preprint, or appraisal says not peer-reviewed | 0.8 | `not-peer-reviewed` |
| Venue unknown or in no curated list | 0.8 | `uncurated-venue` |

## Version history

- **2**: adds the `conceptual` design level (0.6). Version 1 had no level for theory and method papers, so they were rated observational (0.7) or opinion (0.25).
- **1**: initial formula.

## Removed by rule

The script removes these before scoring and counts them in PRISMA "Removed by rule":

- `is_retracted` is true;
- the venue `is_suspected_hijacked` is true.

## Examples

| Source | Relevance | Impact | Quality | Score |
|---|---|---|---|---|
| Systematic review, percentile 0.97, core | 1.0 | 0.97 | 1.0 | 0.987 |
| IPCC report (T1 consensus), core | 1.0 | 0.8 | 1.0 | 0.91 |
| 2026 empirical paper, abstract only, core | 1.0 | 0.5 (too-recent) | 0.7 | 0.61 |
| Practitioner blog (T3 opinion), peripheral | 0.6 | 0.2 | 0.25 | 0.137 |
