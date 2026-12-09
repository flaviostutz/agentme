# Judgement file templates

The agent writes these files; the scripts validate them and do all counting. Paths are relative to the node folder `<run>`. Entries are appended, never edited; for screening the latest stage wins.

## `data/screening.json` (Phase 2, Phase 3)

```json
[
  { "id": "S1", "decision": "include", "stage": "abstract", "relevance": "core" },
  { "id": "S2", "decision": "include", "stage": "abstract", "relevance": "peripheral" },
  { "id": "S3", "decision": "exclude", "stage": "title", "reason": "off-topic" },
  { "id": "S4", "decision": "exclude", "stage": "fulltext", "reason": "no-access" }
]
```

- `decision`: `include` or `exclude`. `stage`: `title`, `abstract` or `fulltext`.
- `relevance` (include only): `core` answers the question directly; `peripheral` gives context, method or adjacent evidence.
- `reason` (exclude only): `off-topic`, `wrong-population`, `wrong-context`, `out-of-years`, `language`, `not-research`, `duplicate`, `no-access`, `low-quality` or `other`.

## `data/appraisal.json` (Phase 3)

```json
[
  { "id": "S1", "design": "synthesis", "peerReviewed": true, "fullText": "full", "limitations": "Single country" },
  { "id": "S2", "design": "conceptual", "peerReviewed": true, "fullText": "abstract-only", "limitations": null }
]
```

- `design`: `synthesis`, `consensus`, `experimental`, `observational`, `modelling`, `conceptual`, `qualitative` or `opinion`, with levels in [references/scoring.md](../references/scoring.md).
- `fullText`: `full` when the converted text was read, `abstract-only` otherwise.

## `data/stances.json` (Phase 3, Phase 4)

```json
{
  "items": [
    { "id": "C1", "name": "Amazon dieback tipping point", "category": "debate" },
    { "id": "C2", "name": "Deforestation lowers regional rainfall", "category": "concept" }
  ],
  "stances": [
    { "source": "S3", "item": "C1", "stance": "supports" },
    { "source": "S17", "item": "C1", "stance": "challenges" },
    { "source": "S9", "item": "C2", "stance": "neutral" }
  ]
}
```

- 4-12 items; `category`: `concept`, `problem`, `solution` or `debate`. Rules for stances are in [references/consensus.md](../references/consensus.md).

## Grey-literature input for `candidates-merge --origin grey` (Phase 2)

```json
[
  {
    "url": "https://www.example.org/report-2024",
    "title": "State of the topic report 2024",
    "year": 2024,
    "publisher": "Example Institute",
    "tier": "T2",
    "authors": ["Ana Silva"],
    "summary": "Two-sentence summary of what the page reports."
  }
]
```

- `url` must be https. `tier`: `T1`, `T2` or `T3` per [references/scoring.md](../references/scoring.md). `authors` is optional.
