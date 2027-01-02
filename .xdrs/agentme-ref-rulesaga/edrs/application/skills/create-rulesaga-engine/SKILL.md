---
name: create-rulesaga-engine
description: >
  Scaffolds a stateful rules engine hello world (facts, Rego rules, connectors, Temporal test run) with the rulesaga libraries (temposaga and regosaga). Use when starting a new rules application.
metadata:
  author: agentme
  version: "3.1.0"
  updated: 2027-01-01
---

## Overview

Create a small order-payment application that runs end to end on an in-process Temporal test server,
ready to be turned into the user's own case. Follows
[agentme-ref-rulesaga-adr-policy-001](../../../../adrs/principles/001-layers.md),
[agentme-ref-rulesaga-edr-policy-101](../../101-rego-rules.md) and [agentme-ref-rulesaga-edr-policy-102](../../102-connectors.md).

### Inputs

#### Required
- Target folder, empty or new.

#### Optional
- Application package name; default `order_payment`.
- Path to a local checkout of the library.

### Outputs

#### Contents
- Starter project files and the output of a passing run.

#### Changes
- Files in the target folder.
- Tools installed by mise.

### Halt Conditions
- Target folder has files to overwrite and the user did not approve it.
- Library cannot be installed from any source.
- `make run` still fails after two fix attempts.

### User Interaction
- Ask before writing into a folder that is not empty.

### Runtime Requirements
- `mise` installed.
- Network access to install tools and packages.

## Instructions

### Phase 1: check the folder

List the target folder. If it has files, show which ones the starter would touch and ask before continuing.

### Phase 2: copy the starter

Copy [.assets/template/](.assets/template/) into the target folder keeping its structure, then rename
`mise.toml` to `.mise.toml` and `gitignore` to `.gitignore`. Copy the files with a command; do not retype them. If another package name was
asked, rename `order_payment/` and `tests/order_payment/`, and replace the name in the `Makefile` and every import.

### Phase 3: get the library

The library is two packages released together: `temposaga` (the Temporal runtime) and `regosaga` (the rules),
which it depends on at the same version. The starter has no default on purpose: never install either from PyPI
by name alone, because someone else could own that name. Use the first source that works and report which one:

1. PyPI, only when `https://pypi.org/pypi/regosaga/json` and `https://pypi.org/pypi/temposaga/json` exist and their
   `info.project_urls` point to `github.com/flaviostutz/agentme`: `LIBRARY="temposaga==<version>"`.
2. A release tag of the repository, both packages in one line:
   `LIBRARY='"git+https://github.com/flaviostutz/agentme.git@rulesaga/<version>#subdirectory=rulesaga/regosaga" "git+https://github.com/flaviostutz/agentme.git@rulesaga/<version>#subdirectory=rulesaga/temposaga"'`
3. A local checkout (ask for one only if none was given): both wheels in `rulesaga/dist/`, building
   them with `make -C rulesaga build` only when the folder has none.

Write the chosen value into the `LIBRARY ?=` line of the project's `Makefile`, then run `make setup`.

### Phase 4: run and verify

Run `make lint`, `make test` and `make run`. The run is correct when it prints two completed sessions and
`charges: 2, refunds: 1`. Fix failures and run again. A `Temporal Server 1.16.0 or newer` warning from the test server is expected.

### Phase 5: hand over

Tell the user, in under 180 words: how to run it, that the library is 0.x and not proven in production, that the
connectors are in-memory stand-ins whose `router` takes the party's webhooks (they take none until given secrets), mounted by `shared/adapters/http/`, that facts (`facts.py`), tasks (`tasks.py`), data files (`data/`, such as the
approval limit), rules and connectors of one aggregate share a folder, with mirrored tests, that the business
texts in the rules are examples to replace, and that the next steps are the skills
[model-facts-catalog](../model-facts-catalog/SKILL.md) and [check-rules-graph](../check-rules-graph/SKILL.md).
A production application also follows
[agentme-edr-103](../../../../../agentme/edrs/application/103-python-project-tooling.md) for its layout, and
[agentme-ref-rulesaga-edr-policy-501](../../../governance/501-testing.md) for its tests: `make test` stays fast, with `make test-integration` and `make test-stress`
with tests that try to break it, run successfully before each release. The starter does not include them.
Its workers run unversioned with `STAGE=dev` and one process serves every queue of its `TempoConfig`; before
production they follow [agentme-ref-rulesaga-edr-policy-302](../../../platform/302-releases.md) and
[agentme-ref-rulesaga-edr-policy-303](../../../platform/303-queues.md).

## Examples

- "Create a stateful rules engine in ./claims" creates the starter there and shows the passing run.
- "Give me a hello world for the rules engine" asks for the target folder, then does the same.

## Edge Cases

- The user wants their own domain at once: finish the starter first, then model the catalog.
- No network: halt and say which tool or package could not be fetched.

## Anti-Patterns

- **Mistake:** Keeping the example's relevance, risks and points of attention when adapting a rule.
  **Why it happens:** Lint accepts them.
  **Instead:** Rewrite each from the user's business, asking when unknown.
- **Mistake:** Writing the engine, saga or lint code into the project.
  **Why it happens:** Only the policies were read.
  **Instead:** Install the library; write only catalog, rules and connectors.
- **Mistake:** Editing a rule without building.
  **Why it happens:** `manifest.json` looks like bookkeeping.
  **Instead:** Run `make build`, and commit the result.
- **Mistake:** Calling `result()` on a session that waits for a timer in the test server.
  **Why it happens:** Time skipping looks automatic.
  **Instead:** Advance with `env.sleep(...)` first, as `shared/adapters/cli/main.py` does.
