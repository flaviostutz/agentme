# Report template

Layout of `<run>/report.md`, created in Phase 2 of [SKILL.md](../SKILL.md) and filled by the later phases. Replace every `<...>` with real content. Sources and Candidates stay empty until Phase 5, and the Interview list is written by `cvs-rank --write` in Phase 10.

```markdown
# CV analysis: <role-slug> (<date>)

> Decision support only; a human makes every hiring decision. Recruitment AI is high-risk under EU AI Act Annex III 4(a).
> Protected attributes were redacted before analysis and did not influence scores (agentme-edr-156).
> Retention: delete this run folder and the source folder once the hiring process ends.

## Inputs
- Role: <role>
- Run folder: <run>
- Additional info: <text or none>
- Team context: <summary, or "skipped, used agentme-bdr-40x ...">
- Sources: <n> converted, <n> skipped
- Scale: 1.0-10.0, one decimal; invite when unrounded Overall > 5.0
- Overall = Base + (Credibility - 5.5) / 4.5, clamped to 1.0-10.0

## Criteria
| Criterion | Aspect | Weight % | CV evidence signals |
|---|---|---|---|

Anchors, <aspect 1>: 1 = ...; 4 = ...; 7 = ...; 10 = ...
(one anchor line per aspect; an aspect the documents do not show scores 3.0)
Anchors, Credibility: 1 = contradicted or false claims; 4 = several strange items; 5.5 = vague, nothing odd (neutral); 7 = concrete and consistent; 10 = concrete, quantified, internally consistent, and consistent across documents when several exist

## Dry-run Scenarios
### S1: <title> (typical delivery)
- Context: ...
- Challenge: ...
- What good looks like: ...
- Aspects: <aspect>, <aspect>
(same for S2 conflict or pressure, and S3 failure or ambiguity)

## Interview aspects
| Aspect | What to listen for |
|---|---|
(5 rows, same for every candidate)

## Sources
| Source | Converted file | Status |
|---|---|---|

## Candidates
| Name | Overall | Base | Credibility | Rationale | <aspect 1> | <aspect 2> | <aspect 3> | Scenario notes | Notes |
|---|---|---|---|---|---|---|---|---|---|

## Interview list (Overall > 5.0)
Invited: <n> of <m>

### 1. <Name> (Overall <x.x>, Credibility <x.x>)
- Chart: [<slug>/interview-chart.md](<slug>/interview-chart.md)

This list is a recommendation; a human decides who to interview.
```
