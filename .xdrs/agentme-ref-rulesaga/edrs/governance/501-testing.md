---
name: agentme-ref-rulesaga-edr-policy-501-testing
description: Mandatory tests and release gates for event-based systems driven by rules and task management - stress tests that try to break consistency (test-stress), saga invariants, connector tests, rule tests on regopy and OPA, lint and deployment checks. Use when testing or releasing such a system, its rules or its connectors.
apply-to: Event-based systems with rules and task management, such as stateful rules engines
valid-from: 2026-12-29
---

# agentme-ref-rulesaga-edr-policy-501: Testing and deploy gates

## Context and Problem Statement

Defects here move money twice or approve cases on missing data.

They also depend on the order and timing of events and on parties they do not control, so tests of the expected flow
find few of these defects.

Which tests are required, and what must pass before a release?

## Decision Outcome

**Try to break the system in many ways, require the stress tests to pass before a release, and block unsafe deployments.**

### Details

#### 01-step-functions-must-pass-invariants

Every task type MUST pass the invariant test kit: no compensation without evidence of effect, no invocation for a retired instance, no settling a retired mutating instance whose effect stands.

#### 02-event-order-must-be-tested

Tests MUST replay the same events in different orders and with duplicates and get the same facts. Engine changes MUST also pass dry runs in virtual time with lost, slow, refused, duplicated and unreadable answers, checking that no unwanted effect stands and that no session waits unreported. Dry runs MUST include parties that contradict themselves, forget confirmed calls, deny calls forever, reuse references and flood, checking that nothing is repeated without limit, that state stays bounded and that an issue names the key, reference and answers.

Every aggregate MUST also have business scenarios, as
[agentme-ref-rulesaga-adr-policy-203](../../adrs/data/203-aggregates.md) rule `13` says. Together they MUST make every
rule fire, as [agentme-ref-rulesaga-edr-policy-101](../application/101-rego-rules.md) rule `13` says.

#### 03-rules-must-run-on-two-engines

Rule tests MUST run on the configured engine and on the `opa` binary and agree, including on the data of the
ruleset. Tests of the library MUST do so for every engine it offers. Rules that call a function of
[agentme-ref-rulesaga-edr-policy-101](../application/101-rego-rules.md) rule `15` run on `regorus` only, so their
scenarios MUST cover each call with a true and a false case.

#### 04-runtime-must-be-tested-with-time-skipping

Workflow tests MUST cover success, cancellation with compensation, refusal and a lost reply using the Temporal time-skipping server. Engine releases MUST also kill real workers before and after each kind of external call and check that no effect is repeated or lost, and measure memory over repeated evaluations.

Restore drills MUST also run against Temporal with its production kind of database, restoring a real backup of it.

#### 05-deploy-gates

A deployment MUST be blocked when graph lint or the scenarios fail, or when a hotfix image would change the Build ID of the workers it
replaces, per [agentme-ref-rulesaga-edr-policy-302](../platform/302-releases.md) rule `04`.

#### 06-stress-tests-are-required

Event-based systems with rules and task management MUST have tests that actively try to break them, by logic edges,
time edges, randomness and injected bugs. Passing tests of the expected flow is not enough.

Every such test MUST check that no effect is repeated or lost, that no state is lost, and that whatever the system
cannot fix by itself is reported as an issue. There MUST be tests for each kind of stress, in one file per kind:

| Kind | Must try at least |
|---|---|
| Concurrency | overlapping events, calls and evaluations, and every order of news that arrives together |
| Misbehaving parties | lost, late, duplicated, unreadable, contradicting and false answers |
| Resource limits | memory exhaustion, oversized state and replies, floods, history growth and engine defects |
| Recovery | killed processes, restored backups, replayed events and comparison with the other party |
| Rule failures | rules that fail for a while with cases open, which MUST keep events and continue |
| Dead ends | loops, deadlocks, rules waiting for each other and goals never reached |
| Time | just before, at and after every deadline, cancel and completion |
| Randomness | random event sequences and orders, with a seed that reproduces a failure |
| Business cases | whole real-world scenarios of things that go wrong |

Every defect found MUST get a test here before it is considered fixed. Times and counts are read from metrics, per
[agentme-ref-rulesaga-edr-policy-403](../operations/403-metrics.md) rule `09`.

#### 07-make-test-must-stay-fast

`make test` MUST hold only the fast tests run during development. Changes MUST be verified with it. Slow tests MUST
have their own targets and MUST NOT be part of it:

| Target | Holds |
|---|---|
| `make test-integration` | tests that need a real Temporal server or database |
| `make test-stress` | the stress tests of rule `06` and other long randomised tests |

This is a deliberate exception to rule 08 of
[agentme-edr-303](../../../agentme/edrs/platform/303-common-targets.md). Coverage thresholds MUST be met by
`make test` alone. CI MUST run the tests that need a server.

#### 08-slow-tests-gate-releases

`make test-integration` and `make test-stress` MUST run successfully on the released commit before every new release,
including pre-releases. The release pipeline MUST run them and stop on failure.

## References

- [agentme-edr-122](../../../agentme/edrs/application/122-unit-test-requirements.md) - Coverage requirements
- [agentme-edr-501](../../../agentme/edrs/governance/501-project-quality-standards.md) - Build, lint and test gate
- [agentme-edr-303](../../../agentme/edrs/platform/303-common-targets.md) - Makefile targets; rule 07 departs from its rule 08
