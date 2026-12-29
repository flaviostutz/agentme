# TODO

<!-- Format: see agentme-edr-001 -->

## [BACKLOG] 26- Throttled sweep with a brake for rule changes (2026-12-29)

- status: open
- prompt: Implement a throttled sweep in `lib/src/stateful_rules/adapters/temporal/` that moves idle open sessions to the deployed ruleset by sending them a `check` event (`Sessions.check_all` does it without a limit), with a brake that stops when the undos or problems counted by `app/evaluation/preview.py` pass configured thresholds. The dry run exists as `stateful-rules preview`. See agentme-ref-stateful-rules-engine-adr-policy-102 rule 08.
- deferred reason: Only the dry run half of entry 18 was requested.
- why this is important: Idle sessions keep old rules until their next event.

## [BACKLOG] 25- Prune settled tasks from the session state (2026-12-29)

- status: open
- prompt: Implement pruning in `lib/src/stateful_rules/app/evaluation/processor.py`: move instances settled for longer than their late window, out of the state, keeping generation counters and what `Processor._index` needs. A late success for a pruned instance must still raise an issue. Extend `lib/tests_stress/resources_test.py`.
- deferred reason: Found in the dry runs review; needs a decision on where the audit trail goes.
- why this is important: A session over 1 MB of state requests no new task until it ends, and an operator cannot free space.

## [BACKLOG] 21- Read projection for search across sessions (2026-12-29)

- status: open
- prompt: Implement a Postgres projection of session facts and task evidence behind a query interface, fed from the session workflow, and replace the one-by-one scan in `Sessions.summaries`.
- deferred reason: Temporal-only queries were accepted for the first version.
- why this is important: Stuck detection and metrics do not scale with many open sessions.

## [BACKLOG] 20- Personal data store adapter and erasure (2026-12-29)

- status: open
- prompt: Implement a port and adapter for personal data referenced by facts, and the erasure flow of agentme-ref-stateful-rules-engine-adr-policy-201 rule 08: stop new tasks, settle in-flight ones, erase.
- deferred reason: Needs a storage choice from a real project.
- why this is important: Workflow history cannot be edited.

