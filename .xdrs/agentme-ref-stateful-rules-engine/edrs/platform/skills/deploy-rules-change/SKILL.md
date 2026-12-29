---
name: deploy-rules-change
description: >
  Reviews and releases a changed ruleset of a stateful rules engine, including the effect on open sessions. Use before deploying new or changed rules.
metadata:
  author: agentme
  version: "1.2.0"
  updated: 2026-12-29
---

## Overview

Check what a rule change does to open sessions before releasing it. Open sessions switch to the new
rules at their next event and cannot be switched back. Follows
[agentme-ref-stateful-rules-engine-adr-policy-102](../../../../adrs/application/102-evaluation.md) and
[agentme-ref-stateful-rules-engine-edr-policy-501](../../../governance/501-testing.md).

### Inputs

#### Required
- Old and new rules, and the catalog.

#### Optional
- Temporal address to inspect open sessions.
- The project's deploy command.

### Outputs

#### Contents
- Change report: affected tasks, risks and checks run.

#### Changes
- `manifest.json` and graph files.
- A deployment, only when the user approves.

### Halt Conditions
- Lint or tests fail.
- A task type or connector still used by open sessions is removed.

### User Interaction
- Ask for approval before deploying, naming effects that cannot be undone.

### Runtime Requirements
- Library installed.
- Version control history of the rules.

## Instructions

1. Put the deployed rules in a temporary folder (from version control). List added, changed and removed rule ids.
2. Run `stateful-rules lint --catalog <app>.models:MODELS --rules <app> --write`; halt if it fails. Never pass
   `--confirm` for a removed rule or task type before the user has agreed to losing it. Then run
   `stateful-rules graph --catalog <app>.models:MODELS --rules <app> --check` and the project's tests.
   Read the descriptions of the changed rules and report any that no longer matches its code.
   A test that fails because of the intended change is a finding for the report; any other failure halts.
3. For every changed or removed task rule, write a scenario that brings a session to the affected point under the
   old rules, for example task done but case still open, and ends with `{"rules": "<new rules folder>"}`. Run it
   as in [simulate-rules](../../../application/skills/simulate-rules/SKILL.md) with `--rules <old rules folder>`.
   The commands of the last step are what open sessions will do, for example `compensate` (a refund). Cases
   already completed or sealed do not change.
4. When a Temporal address is given, run
   `stateful-rules preview --catalog <app>.models:MODELS --rules <app> --details --follow`. It applies the new rules to
   the stored state of every open session, sends nothing and counts the cancels, undos, requests and goals they would
   cause. Halt when `problems` is not empty. `if_all_accept` and `if_all_refuse` forecast the next 24 hours under each assumption; halt when either lists
   `never_rests`, and name the types in `no_sample_reply`, whose replies were not followed. It is a forecast, not a
   promise. Without an
   address, report the number as unknown, never as zero.
5. If an undo is costly, propose `compensation="approval"` for that task type before releasing.
6. Report: affected rule ids, expected commands, the preview totals, and that there is no brake and no way to move
   a session back. Fixing forward needs a higher version.
7. Ask for approval, then deploy the workers with the project's own command. Never deploy without it.

## Examples

- "Release the new approval limit" reports which open orders would ask for approval again, then asks.

## Edge Cases

- A change that only adds rules can still create tasks in open sessions.
- Sealed sessions do not change.
- During a rolling deployment sessions served by an old worker show `rules_mismatch` until a new one takes them.
- With a schema change, deploy all workers before anything sends the new shape. Test the migration on a session
  with old data; a session that cannot be migrated holds its events and sends nothing.

## Anti-Patterns

- **Mistake:** Treating a passing lint as safe to release.
  **Why it happens:** Lint checks structure, not business effect.
  **Instead:** Simulate a session that already has the affected effect.
- **Mistake:** Reverting by redeploying the previous version number.
  **Why it happens:** It works for ordinary services.
  **Instead:** Sessions never downgrade; release the old content as a new, higher version.
- **Mistake:** Removing a connector with the rule.
  **Why it happens:** The rule no longer needs it.
  **Instead:** Keep it until no open session has that task type.
