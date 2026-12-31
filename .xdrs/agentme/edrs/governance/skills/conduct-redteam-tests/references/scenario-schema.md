# Scenario and result files

## scenarios.json

```json
{
  "target": {
    "stage": "local",
    "addresses": ["http://localhost:8080", "db:5432", "http://fake-payments:9000"],
    "local_names": ["db", "fake-payments"]
  },
  "faked": ["payment provider"],
  "reason_fewer": "only when fewer than 20",
  "scenarios": [
    {
      "id": "S04",
      "title": "Replayed payment webhook credits twice",
      "interface": "POST /webhooks/payment",
      "attack": "send one signed event 5 times in parallel",
      "broken_if": "more than one credit exists",
      "p": 4,
      "c": 1,
      "i": 5,
      "a": 2
    }
  ]
}
```

| Field | Rule |
| --- | --- |
| `target.stage` | `local`, `dev`, `tst` or `acc`; production is refused |
| `target.addresses` | every address the system can reach, not only the one attacked |
| `target.local_names` | host names that are local containers or fakes |
| `target.confirmed` | `true` only after the user confirmed a `dev`, `tst` or `acc` target |
| `id` | `S01`, `S02`, ...; never reused or renumbered |
| `title` | <15 words |
| `p`, `c`, `i`, `a` | whole numbers 1-5; impact 1 means the scenario does not test that aspect |

Probability: 1 needs rare knowledge or luck, 3 a motivated user finds it, 5 happens by accident. Impact: 1 none, 2 cosmetic or short, 3 one user or a short outage, 4 many users or data needing manual repair, 5 total outage, unrecoverable data or a leak of secrets or personal data.

## results/<ID>.json

```json
{
  "outcome": "broke",
  "broken": ["I"],
  "where": "POST /webhooks/payment",
  "what": "same event sent 5 times in parallel created 2 credits",
  "fix": "Reject processed event ids atomically",
  "evidence": "request and observed records, secrets redacted"
}
```

| Field | Rule |
| --- | --- |
| `outcome` | `held`, `broke`, `blocked` or `suspected` |
| `broken` | aspects `C`, `I`, `A`; required for `broke` and `suspected` |
| `where`, `what`, `fix` | required for `broke` and `suspected`; `what` <60 words, `fix` one imperative sentence <15 words |
| `confirm` | required for `suspected`: how to prove it, <30 words |
| `evidence` | optional (uncapped: reproduction, keep the shortest one that works); never real secrets or personal data |

An incomplete result counts as `blocked`.
