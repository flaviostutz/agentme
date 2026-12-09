# Consensus labels (consensus-version 1)

The `consensus` script labels each concept, problem, solution or debate ("item") from the stance matrix the agent writes. The agent judges stances; the script does all counting. Any change to a threshold needs a new `consensus-version`.

## Input: `data/stances.json`

The file format, with an example, is in [.assets/data-templates.md](../.assets/data-templates.md#datastancesjson-phase-3-phase-4).

- 4-12 items per review across the categories `concept`, `problem`, `solution` and `debate`. The script refuses more than 12 and warns under 4. Extra or complex items become child-review proposals.
- `supports`: the source states or gives evidence for the item. `challenges`: it disputes it or gives contrary evidence. `neutral`: it mentions the item without taking a position. Tag only what the source actually says, judged from its full text or abstract.
- Each source counts once per item. Stances for sources not in `scores.json` are ignored and reported.

## Measures per item

| Measure | Meaning |
|---|---|
| S | sum of the scores of supporting sources |
| C | sum of the scores of challenging sources |
| S share | S / (S + C) |
| Synthesis? | at least one supporting source has design `synthesis` or `consensus` |
| Recent share | the share of S that comes from sources of the last 5 years |

## Labels, checked in this order

1. **contested**: C / (S + C) >= 0.30 and at least 2 challenging sources.
2. **established**: S share >= 0.75 and (a synthesis supports, or at least 5 supporting sources).
3. **emerging**: at least 2 supporting sources and recent share >= 0.60.
4. **marginal**: everything else, including items with almost no evidence.

## Reading the labels

- An **established** item is the accepted view in the included literature, not proven truth. Check its synthesis sources for age.
- A **contested** item needs the Discussion to explain why sources disagree: method, region, period, funding or definitions.
- An **emerging** item is driven by recent work and may change soon.
- A **marginal** item has too little weighted evidence to judge. Say so instead of presenting it as fact.
