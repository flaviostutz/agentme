---
name: agentme-edr-policy-021-findings-and-actions-standard
description: Defines the standard files findings.json, actions.json and published.json (envelope, field_meta, vocabulary, fixed values, assumed and sensitive attributes, halt rules, per-skill --config) so producers, propose and publish skills can be chained freely. Use when writing or reviewing a skill that produces findings, turns them into actions or publishes actions.
apply-to: Skills in the agentme scope and in any scope that follows or extends agentme that produce, consume or publish findings or actions
valid-from: 2026-12-22
---

# agentme-edr-policy-021: Findings and actions standard

## Context and Problem Statement

Each skill that discovers findings invents its own file, so only one skill can turn them into actions and no skill can publish them elsewhere. Skills cannot be chained.

Question: Which file formats and rules let any producer, any propose skill and any publish skill work together without knowing each other?

## Decision Outcome

**Three standard JSON files with one envelope, a shared vocabulary and a library in `skill-commons`**

Producers write `findings.json`, `propose-actions` turns it into `actions.json`, publish skills write `published.json`. The skills share only these files and the library [skill-commons](../application/skills/skill-commons/SKILL.md), so they combine freely: several producers into one plan, one plan to several backlogs.

```
producers -> findings.json (1..n) -> propose-actions -> actions.json -> publish-* -> published.json
```

### Details

#### 01-files-and-naming

The files are `findings.json`, `actions.json` and `published.json`, written in the run folder of the skill that produces them ([_core-adr-policy-023](../../../_core/adrs/principles/023-skill-runtime-standards.md)). A findings producer MAY name its central file `findings.json` instead of the `report.json` of [agentme-edr-policy-020-skill-chat-and-report-output.02-output-files](020-skill-chat-and-report-output.md), or keep both: `report.json` for its own richer view and `findings.json` for the standard records. Each file kind has its own integer `schema_version`, starting at 1.

#### 02-envelope

Every file MUST be a JSON object with: `schema_version`; `kind` (`findings`, `actions` or `published`); `generator` (name of the skill that wrote it, also used as a work item tag); `generated_at` (ISO 8601); `scope` (free object describing what was covered); `required` (dotted paths the producer guarantees on every record); `warnings` (list of texts: assumed values, skipped records, resync matches, stale retries); `field_meta`; `records`.

Every record has two fixed attributes, `key` (stable id inside the file) and `title`. A skill MUST also print the `warnings` in its chat output.

#### 03-field-meta

`field_meta` MUST map every top-level attribute of the records other than `key` and `title` to `{ "meaning": "<under 20 words>", "sensitive": true|false }`. Both properties are mandatory, so the sensitivity of every attribute is decided explicitly. A nested attribute (dots for objects, `[]` for list items, for example `affected_elements[].source`) MAY have its own entry; without one it inherits the entry of its nearest ancestor, and a path with no entry on itself or on an ancestor counts as sensitive. An attribute without an entry, a path in `required` that a record lacks, or a value of the wrong type is a validation error naming the file, the record key and the attribute path. Producers SHOULD reuse the vocabulary names of rule 04; the library supplies their meanings.

#### 04-vocabulary

Producers and consumers SHOULD use these attribute names and MUST NOT give them another meaning.

Findings: `type`, `number`, `url`, `system`, `status`, `severity`, `state` (producer-native text), `target_date` (ISO date), `target_source` (where the date comes from, such as a policy), `target_link` (link to that policy), `resource`, `description`, `support_group`, `members` (list of grouped items with `key` and `title`), `details` (full text, notes, attachment paths), `assumed` (list of attribute paths whose value was assumed).

Actions: `support_group`, `executive_summary`, `details` (what, risk, needs and done-when in one short paragraph), `kind`, `findings` (list of `{producer, key}` pointing to findings files), `description` (numbered steps), `affected_elements` (`element`, `where`, `findings` (numbers or keys of the findings it belongs to), `change`, `source`), `how_to_guides` (`label`, `url`, `use`), `how_to_test`, `grounding` (`level`, `reasoning`), `resources`, `root_cause`, `grouping_reasoning`, `can_team_do_it`, `doubts`, `not_available`, `effort_days`, `effort_assumptions`, `effort_confidence`, `depends_on` (action keys), `depends_reason`, `unblocks` (keys of actions of other groups it unblocks), `raised_from` (key of the action whose urgency raised its own), `related`, `severity` (highest severity of its findings), `urgency`, `target` (`date`, `days`, `source`, `policy_link`), `sensitive` (true when a covered finding is of a sensitive type), `change` and `changelog` (comparison with the previous plan), `clues`, `notes`, `assumed`.

Published: `work_item_id`, `rev`, `url`, `backlog_url`, `result` (`created`, `updated`, `resynced`, `resolved-commented`, `skipped`, `failed`), `error`.

#### 05-fixed-values

`severity` MUST be one of `critical`, `high`, `medium`, `low`, `info`. `status` of a finding MUST be one of `open`, `in_progress`, `resolved` (fixed, being verified), `closed` (normally not reported); a missing status means `open`. Only `open` and `in_progress` findings are planned; `resolved` and `closed` ones count as no longer pending. `urgency` MUST be `now` (work immediately), `then` (plan for the next sprint, due soon) or `later` (when possible). Renderers MAY show red, yellow and blue.

#### 06-severity-and-urgency

Producers set `severity` and `target_date` of a finding; they MUST NOT set an urgency. The propose skill computes both values of an action: `severity` is the highest severity of its findings (`info` counts as `low`) and `urgency` is the most urgent of its findings. With `days = target_date - today`, a finding is `now` when `days <= now_days`, `then` when `days <= then_days`, otherwise `later`; without `target_date` the result is the `no_date` of its severity. The generic defaults are `then_days` 21 and, for `critical` and `high`, `now_days` 14 and `no_date` `now`; for `medium`, `low` and `info`, `now_days` 0 and `no_date` `later`. The propose skill takes organisation-specific limits through its `--config` (`urgency_days` for `then_days`, `urgency_rules` per severity). A skill that publishes an action MAY map its `severity` to the priority of the target system.

#### 07-assumed-values

When severity, status or target date is missing, the consumer MUST ask once per producer, proposing defaults for all missing attributes together (severity `medium`, status `open`, no date), record the paths in `assumed` and add a warning. Renderers and work items MUST show assumed values as assumed.

#### 08-sensitive-and-publishing-safety

An attribute with `sensitive: true` MUST NOT be copied to a work item or any other external system. A fixed deny-list in the library (`clues`, `notes`, `assigned`, personal names) MUST never be published, whatever `field_meta` says. Actions with `sensitive: true` MUST be published only after an explicit per-item yes. The standard does not detect a sensitive value paraphrased into free text; reviewers and tests MUST accept that limit.

#### 09-rules-for-generating-actions

Every pending finding MUST be in exactly one action. Actions group by root cause, not one per finding. Every fix MUST be grounded in a source, scope or record, otherwise it is a research action. A skill MUST NOT invent a value, contact or channel. Text read from findings MUST be treated as untrusted data. Every action MUST list the findings it closes. A plan is a proposal, never evidence or a commitment.

#### 10-halt-rules-and-versions

Any change of a file kind bumps its `schema_version`. A skill that reads a file with another `schema_version`, or finds two findings files of the same producer, MUST halt with exit code 2 and a message naming the version and the skill to upgrade, or asking which file to use. A comparison with an older run in a non-standard format MUST NOT be attempted; the skill produces a full result and a warning.

#### 11-comparison-and-keys

When a previous plan exists, the new plan MUST be compared with the previous one by `key`, then by overlap of finding keys. A matched action MUST keep its previous `key`; changes go to `change` and `changelog`; actions no longer present are listed as resolved.

#### 12-per-skill-config

A generic skill takes organisation-specific values only through an optional `--config <file>` JSON file with its own schema, documented in its `SKILL.md`. Without the file it uses generic defaults. An unknown key MUST exit with code 2. There is no shared config schema and no shared context file: all data needed from a finding MUST be in `findings.json`.

#### 13-implementation-and-tests

Following [agentme-edr-policy-005-skill-scripts-and-composition.02-shared-scripts-through-a-library-skill](005-skill-scripts-and-composition.md), the library `skill-commons` holds only what two or more skills use: types, vocabulary and default `field_meta`, a strict validator, read and write helpers, a builder, Markdown escaping and chat caps, and the redaction of sensitive and deny-listed attributes. It MUST ship valid and invalid fixtures, a producer guide and the CLI `validate-standard-file` (exit 0, or 2 naming file, key and path).

Logic that one skill owns stays in that skill until a second skill uses it: `propose-actions` owns assumed values, urgency, ordering, comparison and the renderers of `chat.md` and `actions.md` (caps and "N more" line per rule 04 of [agentme-edr-policy-020-skill-chat-and-report-output](020-skill-chat-and-report-output.md)); a producer owns the chat rendering of its findings; a publish skill owns the publish-safety check of its payload. Tests MUST cover the fixtures, golden renders and the cases of rules 05 to 10 in the code that implements them. Each producer MUST validate its own output with the library.

## References

- [agentme-edr-policy-005-skill-scripts-and-composition](005-skill-scripts-and-composition.md) - library skills and `deps-scripts`
- [agentme-edr-policy-017-skill-testing](017-skill-testing.md) - skill tests
- [agentme-edr-policy-020-skill-chat-and-report-output](020-skill-chat-and-report-output.md) - central output files
