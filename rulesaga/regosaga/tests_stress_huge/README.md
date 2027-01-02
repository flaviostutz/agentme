# test-stress-huge: the rules at scale

30 generated applications, 19 to 6,363 rules: source size, lint stages, one evaluation round and a whole `eval`, and
where the time goes. Nothing here needs a runtime.

```bash
cd rulesaga/regosaga
make test-stress-huge                                        # six systems and the ladders
make test-stress-huge APPS=all                               # all 30 systems
make test-stress-huge-ladder                                 # only the ladders
make test-stress-huge APPS="cafe_loyalty saas_billing"       # only some, to try a change quickly
make test-stress-huge LIMIT=900                              # let each test take longer
```

Each test may take `LIMIT` seconds, 60 by default. One that does not finish is stopped, and the bigger ones of the
same kind are skipped; `summary.md` shows which. Systems run from the smallest rules to the largest. `LIMIT=900`
measures further.

The six default systems each showed a different limit: `cafe_loyalty` (small baseline), `order_fulfilment` (items per
fact), `saas_billing` (many task types), `customs` (state size), `core_banking` (rule count) and `megacorp_erp` (all at
once).

Each run goes to `rulesaga/.tmp/test-stress-huge-rules/runs/<time>/`, and `latest` points to the last one:
`summary.md`, raw figures in `results/`, split and item scaling against `opa` in `probes/`.

| Script | Does |
|---|---|
| `generate.py` | writes the applications with the `regosaga` catalog |
| `run.py`, `probe.py` | lint stages, evaluation times, and where they go |
| `engines.py` | compares regopy, OPA as a server, OPA compiled to WASM and Regorus |
| `wasm_check.py` | how failing built-ins behave on those engines |
| `ladder.py`, `run_ladder.sh` | one dimension of a small application at growing sizes |

## Correctness: is every rule processed?

The timing runs do not look at results. `make test-stress-huge-verify` does, with no time measured:

- each ladder at a large size, against every derived fact worked out in plain Python, so a rule that was skipped or gave
  a wrong value is listed;
- the generated systems, round by round against `opa`, with all inputs and with some gone;
- after a change of facts, that exactly the facts that should differ are reported as added, updated or removed.

`opa` shows that the engine runs the rules as OPA would, not that the rules say what was meant: scenarios do that.

## Ladders: time against size

A ladder grows one dimension only. Its table goes to
`rulesaga/.tmp/test-stress-huge-rules/latest-ladder/ladders.md`. The figures below are a reference from one 8 core
laptop (2027-01-01), with engine limits raised, so read them as approximate. Seconds are a whole `eval`, which may take
several rounds, each limited to 10 s by default.

| Ladder | What grows | Size: seconds |
|---|---|---|
| items | items read by 20 rules | 1,000: 0.04 · 10,000: 0.35 · 30,000: 1.1 · 100,000: 3.6 |
| rules | rules over 10 items | 800: 0.04 · 3,200: 0.18 · 24,000: 1.4 · 96,000: 6.6 |
| join | items matched against all others | 300: 0.16 · 500: 0.41 · 1,000: 1.7 · 3,000: 14 |
| group | items counting their group | 300: 0.12 · 1,000: 1.2 · 3,000: 12 · 10,000: over 60 |
| data | keys of one data table, first load | 100,000: 0.18 · 2,000,000: 4.2 |
| payload | bytes of text in the facts | 1 MB: 0.02 · 16 MB: 0.23 · 64 MB: 0.92 |

These are for `regorus`. Joins and groups grow with the square of the items; the other ladders about linearly.

The same applications run as sessions, with the latest findings on scale, in
[temposaga/tests_stress_huge](../../temposaga/tests_stress_huge/README.md).
