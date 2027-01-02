# test-stress-huge: scale dry run of the stateful rules engine (2026-12-30)

The generated applications and the measuring of their rules alone are in
[regosaga/tests_stress_huge](../../regosaga/tests_stress_huge/README.md). This folder runs them as sessions. The
report below was measured before that split, with both in one run.

30 generated applications, 19 to 6,363 rules, built, linted and dry-run with the library at commit `637b9e5`.

## Verdict

| Question | Answer |
|---|---|
| Is correctness kept at scale? | **Yes, as far as tested.** No request repeated, no effect left standing after a rejection, event order did not change outcomes (20 systems checked) |
| Does it survive at 5,000 rules? | **No.** All 4 such systems stall before requesting a single task |
| Where does it start to hurt? | About 1,000 rules or 800 live tasks: passes of 10 to 40 s. About 100 items per fact: over the 10 s limit even with 143 rules |
| Is the folder structure and file size usable? | **Fine up to about 300 rules.** Beyond that, `lint` time, flat folders and very large `facts.py` and generated files get in the way |

## Technical issues

Ordered by severity. "Measured" means seen in a run; "code" means read from the source and not reproduced.

| # | Issue | Evidence |
|---|---|---|
| T1 | **The evaluator does not scale.** `regopy` takes 10.9 s on 5,000 rules where the `opa` binary takes 0.9 s on the same input | measured, idle machine |
| T2 | **Cost grows with the square of items.** 143 rules: 10 items 0.4 s, 50: 2.3 s, 100: 6.9 s, 200: 25 s, 400: 101 s. `opa`: 50: 0.06 s, 400: 0.29 s, 1000: 0.64 s | measured. README says about 300 items is the limit; with 31 input facts it is under 100 |
| T3 | **Limits contradict each other.** One evaluation may take 10 s, a pass runs several (about 5 here), and the workflow gives the pass 60 s. With the engine limit raised, 5,000-rule passes take 80 to 88 s | measured. On a real Temporal server: `pass_failed` forever, not even the 1,221 inputs reach the state |
| T4 | That issue reads `"detail": 1`, the raw `TimeoutType` enum | measured; `workflow.py`, `_pass` |
| T5 | A timed out pass keeps running in its thread while Temporal retries it, so evaluations pile up (each process used 600 to 800 MB) | code: `activities.py` uses `asyncio.to_thread`, which cannot be cancelled |
| T6 | **State ceiling is hard and low.** The ERP system (1,280 task types) fails with `need more than 1200000 bytes` on every pass. The limit cannot be configured | measured |
| T7 | **A case over 1 MB never completes.** Customs and airline rejections undid all 802 and 842 effects, but `state_size_over_cap` stays, so the session is never `completed` | measured |
| T8 | Each instance stores the list of task types it depends on: up to 4 KB (customs) and 45 KB (ERP) per deep instance, against about 440 bytes without it | measured from `manifest.json`; not the cause of T6, which fails on instance count |
| T9 | **Green `build` and `lint` stages say nothing about runtime.** Every static stage passed for all 30 systems, including the 4 that cannot run | measured |
| T10 | State of 817 KB goes over the Temporal SDK payload warning (512 KB) | measured |
| T11 | Recording inputs grows with the square of their number (1,241 in one pass: 1.8 s), from `_fits` serialising the state for each | measured, minor |

## Usability issues

| # | Issue | Evidence |
|---|---|---|
| U1 | **`lint` is too slow to use.** 45 rules: 36 s. 143 rules: 86 s. 315 rules: stopped at 180 s. Static checks of the 315-rule system take about 2 s; the rest is scenario replay on two engines | measured. At 5,000 rules a full scenario cannot pass, as one evaluation is over 10 s |
| U2 | No level between application and aggregate. 40 aggregates sit flat in one folder; a rules folder cannot have subfolders | lint requires `<aggregate>/rules/<topic>.rego` |
| U3 | `facts.py` has no sanctioned split: up to 2,617 lines (10 aggregates, 5,000 rules) | measured |
| U4 | **79% of the words in rule files are metadata comments.** With the 2,000 word limit that is about 16 rules a file, so 230 to 360 files at 5,000 rules | measured |
| U5 | Mandatory `relevance`, `risk` and `policies` invite filler: 6,000 rules with identical text pass lint, which checks only word counts | measured |
| U6 | Generated files stop helping: `rules-all-graph.json` reaches 10.7 MB (300,000 lines) and is committed; 10 to 15 diagrams of the two widest systems exceed GitHub's Mermaid limits | measured |

What worked well: lint messages name file, line and rule; the generator passed lint almost at once; publishing and ownership
rules kept 40 aggregates consistent; static checks stay fast (about 35 s at 5,000 rules, 70 s at 6,400); a failed
evaluation was always safe (issue raised, nothing sent).

U6 changed after these figures: the generated files are no longer committed, only written to `.tmp/` on demand. Their
size and the diagram limits still apply.

## Proposed improvements

| Priority | Change | Solves | Expected effect |
|---|---|---|---|
| 1 | Replace `regopy` at run time with OPA itself (WASM build, or a long-lived `opa` server or sidecar) behind the existing `RulesEngine` port | T1, T2, T3 | 12x on rules, 350x at 400 items, from the `opa` binary figures. Changes a policy decision, so needs your call. WASM and server timings not measured |
| 2 | Re-evaluate only the aggregates whose inputs changed, using the graph `build` already derives | T1, T3 | One aggregate takes under 0.4 s of the 5,000-rule set. Running all of them one after another is slower (15 s), so it helps only when few change |
| 3 | Derive the pass timeout from the evaluation timeout and the passes used; name the timeout in the issue; stop the child when the pass is abandoned | T3, T4, T5 | No silent retry loop |
| 4 | Add a capacity check to `lint`: evaluate the largest declared case (facts, items, tasks) and fail above the time and state limits | T6, T9 | Found before production |
| 5 | Keep `needs` once per task type, prune settled tasks (TODO 25), and do not let `state_size` block completion | T6, T7, T8 | Larger and finishable cases |
| 6 | Make scenarios fast: load only the aggregates a scenario touches, deliver inputs in batches, run the `opa` comparison once per distinct input or only in CI | U1 | Lint in seconds for most edits |
| 7 | Allow a domain level (`<app>/<domain>/<aggregate>/`) and `facts/` packages | U2, U3 | Navigable large applications |
| 8 | Count only code in the file word limit; flag repeated metadata text | U4, U5 | Fewer files, less filler |
| 9 | Split the generated graph per aggregate, or stop committing it; cap edges per diagram | U6 | Readable diffs and diagrams |

Until 1 or 2 is done, the README limits should say: stay under about 500 rules and 50 items per fact in one session.
This is a judgement from the figures below, with room under the 10 s limit, not a tested guarantee.

## Results by system

"1 eval" is one evaluation of all input facts; "-" means not run. Seconds of the longest pass for the four very large
systems are with raised limits, except `megacorp_erp`, which failed in both.

| System | Rules | Fact / task types | Largest facts.py lines | 1 eval s | Longest pass s | State KB | Tasks | Happy run | Faults | Reject | Order indep. |
|---|---|---|---|---|---|---|---|---|---|---|---|
| cafe_loyalty | 19 | 13 / 2 | 75 | 0.015 | 0.15 | 3 | 2 | completed | ok | ok, 2 undone | yes |
| library_loan | 39 | 27 / 3 | 97 | 0.029 | 0.25 | 6 | 3 | completed | ok | ok, 2 undone | yes |
| gym_membership | 39 | 27 / 3 | 97 | 0.027 | 0.24 | 6 | 3 | completed | ok | ok, 3 undone | yes |
| hotel_booking | 45 | 27 / 9 | 97 | 0.033 | 0.31 | 23 | 24 | completed | 1 refused, reported | ok, 20 undone | yes |
| pet_insurance | 51 | 36 / 3 | 118 | 0.039 | 1.12 | 8 | 3 | completed | ok | ok, 2 undone | yes |
| event_tickets | 60 | 36 / 12 | 118 | 0.146 | 1.47 | 22 | 21 | completed | 1 refused, reported | ok, 19 undone | yes |
| school_enrolment | 63 | 45 / 3 | 139 | 0.116 | 1.94 | 9 | 3 | completed | ok | ok, 2 undone | yes |
| car_rental | 67 | 47 / 4 | 118 | 0.299 | 2.14 | 14 | 8 | completed | ok | ok, 2 undone | yes |
| order_fulfilment | 143 | 103 / 5 | 181 | 0.486 | 4.0 | 29 | 10 | completed | ok | ok, 2 undone | yes |
| consumer_loan | 183 | 133 / 5 | 223 | 0.322 | 1.71 | 26 | 5 | completed | ok | ok, 2 undone | yes |
| travel_expense | 183 | 133 / 5 | 223 | 0.283 | 2.37 | 44 | 15 | completed | 1 refused, reported | ok, 3 undone | yes |
| hr_onboarding | 207 | 123 / 42 | 181 | 0.168 | 1.6 | 86 | 78 | completed | 4 refused, reported | ok, 73 undone | yes |
| telecom_provision | 207 | 123 / 42 | 180 | 0.591 | 2.65 | 121 | 120 | completed | 6 refused, reported | ok, 112 undone | yes |
| real_estate | 315 | 231 / 6 | 307 | 0.588 | 7.01 | 44 | 6 | completed | ok | ok, 2 undone | yes |
| gov_permit | 363 | 267 / 6 | 349 | 0.39 | 3.43 | 51 | 6 | completed | ok | ok, 6 undone | yes |
| university | 267 | 195 / 6 | 265 | 0.342 | 2.74 | 47 | 12 | completed | ok | ok, 4 undone | yes |
| marketplace_dispute | 267 | 195 / 6 | 265 | 0.964 | 6.51 | 60 | 18 | completed | 1 refused, reported | ok, 3 undone | yes |
| saas_billing | 297 | 177 / 60 | 244 | 0.428 | 9.64 | 416 | 456 | completed | 28 refused, reported | ok, 436 undone | yes |
| auto_claims | 843 | 623 / 10 | 475 | 1.274 | 17.21 | 141 | 20 | completed | ok | ok, 2 undone | - |
| kyc_aml | 1003 | 743 / 10 | 559 | 1.237 | 8.85 | 147 | 10 | completed | ok | ok, 10 undone | yes |
| prior_auth | 675 | 403 / 136 | 391 | 0.691 | 9.97 | 417 | 400 | completed | 27 refused, reported | ok, 388 undone | yes |
| clinical_trial | 1107 | 819 / 12 | 517 | 1.391 | 10.56 | 158 | 12 | completed | ok | ok, 2 undone | - |
| customs | 1043 | 623 / 210 | 475 | 1.262 | 35.24 | 844 | 820 | completed | 47 refused, reported | goal.case.rejected {'state_size_over_cap': 1} | - |
| trade_finance | 1043 | 773 / 10 | 580 | 1.823 | 10.73 | 153 | 10 | completed | ok | ok, 2 undone | - |
| pharma_release | 1491 | 1107 / 12 | 685 | 2.018 | 42.19 | 213 | 12 | completed | ok | ok, 3 undone | - |
| airline_disruption | 1443 | 863 / 290 | 643 | 1.641 | 32.48 | 904 | 860 | completed | 50 refused, reported | goal.case.rejected {'state_size_over_cap': 1} | - |
| core_banking | 5123 | 3803 / 40 | 706 | **>10** (12.351) | 87.96 | 739 | 12 | **stalls** | - | - | - |
| hospital_network | 5103 | 3803 / 25 | 1106 | **>10** (11.304) | 83.46 | 753 | 25 | **stalls** | - | - | - |
| national_tax | 4923 | 3683 / 10 | 2617 | **>10** (11.037) | 80.83 | 679 | 10 | **stalls** | - | - | - |
| megacorp_erp | 6363 | 3803 / 1280 | 707 | **>10** (10.119) | 43.71 | 283 | 0 | **stalls** | - | - | - |

"N refused, reported": the fault run refuses some requests on purpose; each stayed as an issue for an operator.
`customs` and `airline_disruption` rejections undid everything but cannot complete (T7).

### On a real Temporal test server

| System | Result |
|---|---|
| `saas_billing` (297 rules) | completed in 32 s, 456 requests, 4.3 MB history |
| `customs` (1,043 rules) | completed in 163 s, 820 requests, continued as new, payload warnings |
| `national_tax` (4,923 rules), engine limits raised | no input ever processed in 500 s, `pass_failed` |

## How it was tested, and what that does not show

- Each aggregate has screening rules (finding, escalation, alarm), a review task and a published verdict that gates
  the aggregates downstream (chain, star or graph). Some systems also use one task type per check. One session ends
  as completed, rejected or expired.
- The systems differ in size, names and shape, but share one rule template. Real rules have joins and aggregations,
  which were not tried, so real figures can be worse.
- Dry runs drive the same `SessionLoop` as the workflow, with parties that answer at once. Faults: 10% lost answers,
  5% refusals, 5% duplicates. Silent or contradicting parties are covered by `temposaga/tests_stress`, not here.
- One session at a time. Not tested: many large sessions together, several workers, a production Temporal cluster,
  Postgres. The repository test suites were not run, as no library code changed.
- Timings are from one 8 core laptop. Part of the 30-system run shared it with other work, so read seconds in the
  table as approximate. The evaluator comparisons (T1, T2) ran on an idle machine.

## Run it again

```bash
cd rulesaga
make test-stress-huge                                        # six systems and the ladders
make test-stress-huge APPS=all                               # all 30 systems
make test-stress-huge-ladder                                 # only the ladders
make test-stress-huge APPS="cafe_loyalty saas_billing"       # only some, to try a change quickly
make test-stress-huge LIMIT=900                              # let each test take longer
```

Each test may take `LIMIT` seconds, 60 by default. One that does not finish is stopped, and the bigger ones of the
same kind are skipped; `summary.md` shows which. Systems run from the smallest rules to the largest. `LIMIT=900`
measures further.
The figures above were measured without this cap.

Each run goes to `rulesaga/.tmp/test-stress-huge/runs/<time>/`, and `latest` points to the last one:

| File | Holds |
|---|---|
| `summary.md` | the session columns of the table above |
| `results/` | raw figures of every system and phase |
| `probes/` | `lint` times (U1), items per fact in a pass (T2), recording cost (T11), state breakdown (T8) |
| `commit.txt` | the commit and uncommitted library files tested |

It exits with an error when a script crashes or `lint` refuses a generated application, which means the generator has
fallen behind the library. Slow or stalled systems are findings, not errors: read `summary.md`.

The raw output behind the figures above is in `.tmp/test-stress-huge/baseline-2026-12-30/`. It is not committed, so
copy it elsewhere to keep it.

## Sessions on a Temporal server

```bash
make test-stress-huge-temporal                               # six systems, each test up to LIMIT=60 s
make test-stress-huge-temporal APPS=all                      # all 30 systems
make test-stress-huge-temporal APPS="cafe_loyalty"           # only some
```

The same generated rules and facts, sent as inputs to a session through the real client, workflow and worker on a
Temporal test server, with desks that approve at once. A system that does not complete is run again with the limits
of an evaluation and of a pass raised, and one system is run with more items per fact (`ITEMS="10 50 100 200"`).
`summary.md` in `rulesaga/.tmp/test-stress-huge-temporal/latest/` shows completion, requests sent twice, continued
runs, history and state size, the slowest query, memory and engine issues.

## Changes since these figures

The figures were measured at commit `637b9e5`. The scripts were then adapted to newer library code (`submit`,
`mode="async"`, `late_window`, unversioned workers), so they no longer run against that commit, and the figures above
have not been measured again in full.
