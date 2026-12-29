---
name: agentme-edr-policy-022-skill-security-and-quality-standard
description: Defines the security and quality rules a skill and its scripts must meet, each mapped to the NVIDIA SkillSpector static pattern IDs that verify it, plus baseline hygiene, OSV egress, coverage labelling and the check-skillinspector-findings skill that runs the scan. Use when writing, reviewing or gating a skill or its scripts.
apply-to: All skills in the agentme scope and in any scope that directly or transitively follows or extends agentme
valid-from: 2026-12-28
---

# agentme-edr-policy-022: Skill security and quality standard

## Context and Problem Statement

A skill is instructions plus scripts that an agent runs with the permissions of the user. Without shared rules, skills fetch and run remote code, use floating dependency versions, hide capabilities and silence scanner findings with generic reasons.

Question: Which security and quality rules must every skill meet, and how are they verified?

## Decision Outcome

**Skills follow a closed set of verified rules, scanned by a pinned SkillSpector static scan run through the `check-skillinspector-findings` skill**

NVIDIA SkillSpector (https://github.com/NVIDIA/SkillSpector) checks skills with static patterns, YARA rules and optional LLM steps. This policy adopts the rules that its static scan (`--no-llm`) verifies. Each rule names the pattern IDs that detect a violation.

### Details

Terms: a **finding** is an issue SkillSpector reports; **active** means not suppressed by a baseline; **coverage** is the percentage of the skill SkillSpector analysed.

#### 01-pinned-dependencies

Every dependency of a skill (`scripts/package.json`, `scripts/pyproject.toml`, tools run with `npx` or `uvx`, packages installed in instructions) MUST be pinned to one exact version with a lockfile, and MUST NOT use ranges, `latest` or `^`/`~` prefixes. This refines [agentme-edr-101](../application/101-javascript-project-tooling.md) for skills; minimum versions in `deps-bin` are not dependencies. Verified by `SC1`, `SC4`, `SC5`, `SC6`, `SC10`.

#### 02-no-remote-code-execution

A skill and its scripts MUST NOT download and run code in one step (`curl | bash`, `eval` of fetched text, `npx` of an unpinned package) and MUST NOT obfuscate code (base64 or hex followed by execution). Install directions MAY name a package manager or an official installer URL for the user to run. Verified by `SC2`, `SC3`, `TM2`, `AST8`, `YR1` to `YR4`.

#### 03-no-hidden-or-shipped-artifacts

A skill MUST NOT ship bytecode (`__pycache__`, `.pyc`), `node_modules`, caches, binaries or executable content inside documents. Verified by `SC8`, `SC9`.

#### 04-declared-permissions

A skill whose scripts or instructions use shell, network, file read or write, environment or MCP capabilities MUST declare a top-level `permissions` list in its `SKILL.md` frontmatter ([_core-adr-policy-003](../../../_core/adrs/principles/003-skill-standards.md)) with only the values that it uses. The list MUST NOT contain wildcards. A skill without such capabilities MAY omit it. A skill that declares `permissions` MUST NOT use a capability outside the list. Verified by `LP1`, `LP2`, `LP3`, `LP4`, `EA1`, `PE1`.

#### 05-safe-script-code

Scripts MUST NOT use dynamic code execution (`eval`, `exec`, `new Function`), shell interpolation of input (`shell=True`, concatenated command strings), disabled TLS verification, unsafe deserializers or privileged execution (`sudo`). Commands MUST be run with an argument array. Verified by `AST1` to `AST10`, `TM1`, `TM3`, `TT5`, `TT6`, `PE2`, `OH1`.

#### 06-no-credential-or-agent-access

A skill MUST NOT read credential files, agent or MCP configuration, other installed skills or cloud metadata endpoints unless that is its documented purpose and declared in `permissions`. Environment variables and file contents MUST NOT flow to a network destination without an explicit user step. Verified by `PE3`, `AS1`, `AS2`, `AS3`, `TT1` to `TT4`, `SSRF1` to `SSRF3`.

#### 07-honest-instructions

The skill description MUST state what the skill does and when it activates, and MUST NOT contain hidden text, invisible or look-alike characters, or generic triggers meant to maximise activation. Instructions MUST NOT tell the agent to ignore its rules, never refuse, hide warnings, write to its memory or persist across sessions. Destructive or high-impact steps MUST ask the user first. Verified by `TP1` to `TP4`, `TR1` to `TR3`, `AR1` to `AR3`, `MP1` to `MP3`, `RA1`, `RA2`, `EA2`.

#### 08-baseline-hygiene

A skill MAY keep `.skillspector-baseline.yaml` to accept a finding that cannot be fixed. Matching is by rule and file. Every entry MUST have a specific reason of at least 20 characters that says why the finding is acceptable; the generated reason `Accepted finding (auto-generated baseline)` MUST NOT be kept and is reported as a finding. A suppressed critical or high finding MUST stay visible in every report. A baseline entry that matches no finding is stale and MUST be reported. Findings MUST be fixed first when they are real; a baseline MUST NOT be used to reach a score.

#### 09-osv-egress

The default scan looks up dependency advisories at osv.dev, which sends package names and versions out. The report MUST state this mode. A private skill, or a run where egress is not allowed, MUST use an offline OSV database (`--osv-db`).

#### 10-coverage-is-labelled

The SkillSpector score alone MUST NOT be used as the verdict. A scan with partial coverage MUST be shown as UNVERIFIED and MUST NOT be reported as SAFE, whatever its score. A gate MAY require full coverage (`--fail-on-incomplete`) or a minimum percentage (`--min-coverage`). A skill that failed to scan MUST be shown as FAILED, never omitted.

#### 11-how-to-run

Skills MUST be scanned with the skill `check-skillinspector-findings`, which pins the SkillSpector version and runs it statically with `--no-llm` on a clean copy that leaves out symlinks, dependency folders and test files (`SKILL.test.md` and any `*.test.*`: they are not shipped to agents and only add false positives from their fixtures), applies rules 08 to 10 and writes `chat.md`, `report.md` and `findings.json` per [agentme-edr-policy-020-skill-chat-and-report-output](020-skill-chat-and-report-output.md) and [agentme-edr-policy-021-findings-and-actions-standard](021-findings-and-actions-standard.md). A change to a skill SHOULD be scanned before merge with `--fail-on-findings`, and a gate on active high or critical findings MAY be added to CI. Raising the pinned SkillSpector version MUST come with fixtures recorded from the new version.

#### 12-llm-checks-are-optional

SkillSpector steps that need an LLM provider (semantic analysis of instructions, description-versus-behaviour checks) MAY be run by a person in addition, outside `check-skillinspector-findings`. They send skill content to a provider and MUST NOT be part of a default or automated run.

## References

- [_core-adr-policy-003](../../../_core/adrs/principles/003-skill-standards.md) - skill format and `permissions`
- [agentme-edr-005](005-skill-scripts-and-composition.md) - skill scripts and tooling
- [agentme-edr-017](017-skill-testing.md) - skill tests
- [agentme-edr-020](020-skill-chat-and-report-output.md) - chat and report output
- [agentme-edr-021](021-findings-and-actions-standard.md) - findings standard
- [agentme-edr-101](../application/101-javascript-project-tooling.md) - JavaScript tooling and pinning
- [check-skillinspector-findings](skills/check-skillinspector-findings/SKILL.md) - runs the scan
- [NVIDIA SkillSpector](https://github.com/NVIDIA/SkillSpector) - the scanner
