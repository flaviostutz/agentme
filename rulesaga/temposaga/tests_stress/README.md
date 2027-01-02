# Stress tests

Edge cases that once broke the engine, or could. Each run checks that no effect is repeated or lost, that no state
is lost, and that whatever the engine cannot solve is visible as an issue.

```bash
make test-stress            # not part of `make test`; must pass before a release
make test-stress-postgres   # this suite and test-integration on Temporal with Postgres; needs Docker
```

| File | Kind of stress |
|---|---|
| `concurrency_test.py` | events, calls and passes that overlap, also every order of news of the same second |
| `misbehaving_parties_test.py` | lost, late, wrong, contradicting and lying answers |
| `resources_test.py` | memory, size limits, floods, history growth and engine bugs |
| `recovery_test.py` | killed workers, restored states, replay, comparison with the provider's list |
| `postgres_restore_test.py` | a restore of the database of Temporal itself |
| `broken_rules_test.py` | rules that fail for a while, or a catalog that lacks a task type a session holds |
| `dead_ends_test.py` | loops, rules that wait for each other, goals never reached |
| `time_test.py` | every second around deadlines, cancels and completion |
| `metric_counts_test.py` | metric counts against the session, with lying parties and reopened cases |
| `randomness_test.py` | seeded random faults, lies, deployments and restores; rerun a seed with `-k` |
| `business_cases_test.py` | whole orders as they happen in real life |
| `operations_test.py` | pause, resume, stops, releases and retries among random events, checked after every pass |
| `operations_server_test.py` | many held sessions released at a rate (`SR_HELD_SESSIONS=3000` for the full size), control workflow killed, workers restarted, racing commands |

The engine's own limits (runaway, crashed and memory-hungry evaluations) are tested in
[regosaga/tests_stress](../../regosaga/tests_stress/), and `make test-stress` runs both.

`world.py` runs one session in virtual time with scripted parties, on the same loop as the workflow. A scenario
ends with `World.check()`. When you fix a defect, add its scenario to the matching file.
