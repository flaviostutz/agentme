# TODO

<!-- Format: see agentme-edr-001 -->

## [BACKLOG] 41- Try the example and provider connectors against live sandboxes (2027-01-01)

- status: open
- prompt: Check the webhook route and key handling of `examples/order-payment/order_payment/payment/adapters/connectors/stripe.py` against the Stripe test mode with CLI-forwarded webhooks, and the stand-ins of `temposaga/tests/providers.py` (Adyen, PayPal, Paddle) against their sandboxes. Confirm the metadata each event echoes (assumed for Adyen `additionalData` `metadata.*`), event names, the Adyen `[accepted]` answer and that `poll` can find a request by its reference. Needs test credentials from the user.
- deferred reason: No credentials; signatures were only checked against documentation and official libraries.
- why this is important: Real provider behaviour is unproven.

## [BACKLOG] 40- Handle provider idempotency keys expiring before a case ends (2027-01-01)

- status: open
- prompt: In plan mode, design what temposaga does when a resend happens after the party forgot the idempotency key (Stripe at least 24 h, Adyen 7 to 14 days, sessions last weeks). See `resend_after`, `max_sends` in `temposaga/src/temposaga/app/facts/catalog.py` and `_live_step` in `app/saga/step.py`; agentme-edr-131 rule 05 says a key must not be resent after the window. Open question: a declared key lifetime per task type, after which an operator must approve.
- deferred reason: Out of scope of the key and webhook change.
- why this is important: A late resend can charge twice.

## [BACKLOG] 39- Transpile Rego rules to CLIPS (2026-12-31)

- status: open
- prompt: In plan mode, design a transpiler from the Rego subset used by regosaga rules to CLIPS, so that the CLIPS engine (native forward chaining with Rete, very fast) could run behind the `RulesEngine` port. Cons to weigh: no arbitrary JSON nesting, comprehensions, inline `count` or `sum`, ordered `else` chains, `with` overrides or the 150+ built-ins of OPA, which forces strict flat schemas and custom transpiler engineering.
- deferred reason: An idea to evaluate later.
- why this is important: Large rule sets and many items are the current limit of evaluation time.

## [BACKLOG] 38- Align engine retry and polling defaults with integration policies (2026-12-31)

- status: open
- prompt: Align the defaults of `TaskType` in `temposaga/src/temposaga/app/facts/catalog.py` with the retry profiles of agentme-edr-policy-131 rule 10 (`polling`: 30 s doubling to 15 min; `recovery`: 5 min doubling to 1 h, 10 attempts, full jitter). Today polling starts at `poll_every` 300 s and doubles up to `poll_max` (ten times `poll_every`, at most 1 h), `resend_backoff` is 1.0 and `max_sends` is 10. Also check the connector defaults against agentme-edr-132 and 133. Where a default stays different, record the reason in the runtime policy.
- deferred reason: The policies were written first, by decision.
- why this is important: The reference implementation should follow the policies it references.

## [BACKLOG] 37- Date built-ins in rules on the regorus engine (2027-01-01)

- status: open
- prompt: The `acceldata-regorus` 0.13.0 wheel is built without `time.*` and about 90 other OPA built-ins (`NOT_IN_REGORUS` in `regosaga/src/regosaga/adapters/connectors/rego/engine.py`). Evaluate a build of regorus with all its features, from microsoft/regorus or another publisher, and shrink the list.
- deferred reason: The engine package was chosen by decision.
- why this is important: Rules cannot parse or compare timestamps on the default engine.

## [BACKLOG] 34- Keep the last known stops when the control workflow is slow (2026-12-31)

- status: open
- prompt: `Stops._query` in `temposaga/src/temposaga/adapters/temporal/control.py` returns no stops after one 2 s query timeout, so held calls can go out during an incident. Consider keeping the last known stops on a timeout. Needs a change to agentme-ref-rulesaga-edr-policy-402 rule 07.
- deferred reason: Needs a policy decision.
- why this is important: A stop is used during incidents, when the server is likeliest to be slow.

## 33- Do not send calls that were cancelled, paused or stopped while queued (2027-01-01)

- status: open
- prompt: Fix calls queued behind the per-session call limit (`TempoConfig.calls_per_session`, enforced in `temposaga/src/temposaga/adapters/temporal/workflow.py`) or waiting on a task queue: they are already recorded as sent and execute without a second check, after a cancel, pause or stop. Found by reading the code: confirm it with a failing test first. Idea: before a queued call starts, check the state again and record `not_sent`.
- deferred reason: Left out of the current fixes by decision.
- why this is important: A cancelled case can still send charges and then refund them.

## [BACKLOG] 32- Re-evaluate only the rules packages whose facts changed (2026-12-31)

- status: open
- prompt: In plan mode, design selective evaluation: have `build` record in `manifest.json` which facts each rules package reads, and make `regosaga/src/regosaga/app/evaluation/evaluate.py` and `adapters/connectors/rego/engine.py` re-run only the packages whose facts changed, reusing the other outputs of the same pass. Keep agentme-ref-rulesaga-adr-policy-102 rule 01 (no incremental retraction) and compare results with a full evaluation in `temposaga/tests_stress/`.
- deferred reason: Largest change of the bottlenecks found in review; needs careful design.
- why this is important: One evaluation took about 300 ms with 100 rules and 10 items, and a pass needs several. Reusing the interpreter saved only about 7%.

## [BACKLOG] 31- Do not serialize the whole state for every recorded event (2026-12-31)

- status: open
- prompt: In `temposaga/src/temposaga/app/evaluation/processor.py`, `_fits` serializes the whole state for every input and reply. Measure the state once per pass and add the size of each stored value, keeping the same size caps. Add a stress test with a burst of small inputs on a large session.
- deferred reason: To be done carefully later; it guards the state size limits.
- why this is important: 1,000 inputs on a 395 KB state took 4.3 s, and larger states could approach the pass timeout.

## [BACKLOG] 30- Choose the version of a new session by feature flag (2026-12-30)

- status: open
- prompt: Add an optional hook to `Sessions` in `temposaga/src/temposaga/adapters/temporal/runtime.py` that picks the Build ID when a session is started, from the application's feature flag service, and pins it with `PinnedVersioningOverride`. Check that the picked version has workers, and follow Temporal's current version when the hook fails. Then update agentme-ref-rulesaga-edr-policy-302 rule 03.
- deferred reason: Current and ramping versions cover rollouts for now.
- why this is important: Ramping chooses sessions by id, not by audience.

## [BACKLOG] 29- Migrate the facts of open sessions to a fixed version (2026-12-30)

- status: open
- prompt: In plan mode, design an operator-run migration that converts the facts of sessions of one build and continues them as new on a fixed one. It must keep effects, idempotency keys and history, and preview the calls the new rules would make first.
- deferred reason: A rule defect is handled with stops and manual fixes for now.
- why this is important: Sessions pinned to a defective version keep the defect until they end.

## [BACKLOG] 27- Manual overrides of facts, outcomes and goals (2026-12-30)

- status: open
- prompt: In plan mode, design manual overrides on top of `temposaga/src/temposaga/app/evaluation/control.py` and `adapters/temporal/operations.py`. Proposed API shape, each needing actor and evidence and shown in history: `override_fact(session_id, name, value)` recorded as a fact with source `operator`; `override_outcome(session_id, instance, outcome, ref)` recorded as evidence like a reply; `override_goal(session_id, goal)` that seals the session. Never by editing state or restarting a workflow (agentme-ref-rulesaga-edr-policy-402 rule 09). Preview the calls each would cause first.
- deferred reason: Asked for as a later step.
- why this is important: Some incidents cannot be fixed by retry, settle or resolve.

## [BACKLOG] 25- Prune settled tasks from the session state (2026-12-29)

- status: open
- prompt: Implement pruning in `temposaga/src/temposaga/app/evaluation/processor.py`: move instances settled for longer than their late window, out of the state, keeping generation counters and what `Processor._index` needs. A late success for a pruned instance must still raise an issue. Extend `temposaga/tests_stress/resources_test.py`.
- deferred reason: Found in the dry runs review; needs a decision on where the audit trail goes.
- why this is important: A session over 1 MB of state requests no new task until it ends, and an operator cannot free space.

## [BACKLOG] 21- Read projection for search across sessions (2026-12-29)

- status: open
- prompt: Implement a Postgres projection of session facts and task evidence behind a query interface, fed from the session workflow, and replace the one-by-one scan of `Sessions.read`.
- deferred reason: Temporal-only queries were accepted for the first version.
- why this is important: Reading facts and evidence across many open sessions does not scale.

## [BACKLOG] 20- Personal data store adapter and erasure (2026-12-29)

- status: open
- prompt: Implement a port and adapter for personal data referenced by facts, and the erasure flow of agentme-ref-rulesaga-adr-policy-201 rule 08: stop new tasks, settle in-flight ones, erase.
- deferred reason: Needs a storage choice from a real project.
- why this is important: Workflow history cannot be edited.

