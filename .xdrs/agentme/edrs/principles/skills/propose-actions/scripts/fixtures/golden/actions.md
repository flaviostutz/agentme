# Plan of actions

Generated 2026-05-04T10:00:00.000Z from the findings of code-scanner, audit-tool.
No previous plan to compare with.

> A proposal of actions for the pending findings; it is not a commitment and not evidence.

> Warning: code-scanner: 2 finding(s) of code-scanner lacked target\_date; the values were assumed
> Warning: audit-tool: 1 finding(s) of audit-tool lacked severity, status, target\_date; the values were assumed
> Warning: 1 finding(s) are resolved or closed: not planned, shown as no longer pending

## Executive summary

Three findings on the payments API share one root cause and are fixed together first. The flag cleanup needs research. The access review is only listed.

## Summary

| Group | Actions | now | then | later | 🔴 | 🟡 | 🔵 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Platform | 1 | 1 | 0 | 0 | 2 | 0 | 1 |
| Web | 1 | 0 | 0 | 1 | 0 | 0 | 1 |
| Security | 1 | 0 | 0 | 1 | 0 | 0 | 1 |

## Platform

1 action · 🔴 2 · 🟡 0 · 🔵 1

| # | Status | Action | Details | Est. | Target date | Findings |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 🔴 | **[Disable TLS 1.0 and weak ciphers on the payments API](#-1---disable-tls-10-and-weak-ciphers-on-the-payments-api)** | One configuration change closes the certificate, protocol and cipher findings of the payments API. | 2d? | 2026-05-04 (0d) | 🔴1🔴2🔵3 |

### 🔴 1 - Disable TLS 1.0 and weak ciphers on the payments API

- **Target date:** 2026-05-04 (0d)
- **Estimate:** 2d (medium confidence)
- **Findings closed:** 🔴 2 · 🟡 0 · 🔵 1

**Executive summary:** One configuration change closes the certificate, protocol and cipher findings of the payments API.

**Description**

1. Set the minimum protocol to TLS 1.2 in the payments API gateway configuration.
2. Replace the cipher list with the approved list of the platform guide.
3. Renew the gateway certificate.

**Affected Elements**

| Element | Where | Findings | Proposed change | Source |
| --- | --- | --- | --- | --- |
| payments-api gateway | tls section | - | min\_version 1.2 | https://docs.example.invalid/tls-baseline |

**How-to guides**

- [TLS baseline](https://docs.example.invalid/tls-baseline): approved cipher list

**How to Test**

Run the TLS scan against the payments API and expect no protocol or cipher finding.

#### Analysis

**Grounding:** Grounded (the procedure and values are stated by the references). The baseline guide lists the protocol and the ciphers.

**Resources**

- none documented

**Root cause:** The gateway still uses the template configuration created before the security baseline.

**Grouping reasoning:** -

**Can the team do this?** -

**Doubts:** none

**Not available:** none

#### Related Findings (closed when this action is done)

| Finding | Type | System | Severity | State | Target | Resource | Description |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CS-1 (link unavailable) | vulnerability | code-scanner | high | open | 2026-05-10 | payments-api | TLS 1.0 is still enabled |
| AT-7 (link unavailable) | vulnerability | audit-tool | high | open | 2026-05-04 | payments-api | - |
| CS-2 (link unavailable) | vulnerability | code-scanner | medium | open | 2026-07-01 | payments-api | - |

## Web

1 action · 🔴 0 · 🟡 0 · 🔵 1

| # | Status | Action | Details | Est. | Target date | Findings |
| --- | --- | --- | --- | --- | --- | --- |
| 2 | 🔵 | **[Find the owner of the unused checkout flag](#-2---find-the-owner-of-the-unused-checkout-flag)** | Nobody documented how flags are retired, so the owner and the procedure must be found first. | - | n/a | 🔵1 |

### 🔵 2 - Find the owner of the unused checkout flag

- **Target date:** n/a
- **Findings closed:** 🔴 0 · 🟡 0 · 🔵 1

**Executive summary:** Nobody documented how flags are retired, so the owner and the procedure must be found first.

**Description**

1. Ask the Web team who owns the flag.
2. Find the procedure to retire a flag.

**Affected Elements**

- none documented

**How-to guides**

- none documented

**How to Test**

-

#### Analysis

**Grounding:** Needs research (no clear reference found to propose a fix). No guide for retiring feature flags was found in the policies.

**Resources**

- none documented

**Root cause:** -

**Grouping reasoning:** -

**Can the team do this?** -

**Doubts:** none

**Not available:** Procedure to retire a feature flag

#### Related Findings (closed when this action is done)

| Finding | Type | System | Severity | State | Target | Resource | Description |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CS-3 (link unavailable) | hygiene | code-scanner | low | in\_progress | - | checkout | - |

## Security

1 action · 🔴 0 · 🟡 0 · 🔵 1

| # | Status | Action | Details | Est. | Target date | Findings |
| --- | --- | --- | --- | --- | --- | --- |
| 3 | 🔵 | **[Research: Security / compliance / access-control](#-3---research-security--compliance--access-control)** | Listed only, not detailed. Detail it to get the fix and the risk. Needs: nothing. Done when: AT-8 close. [NEEDS REFINING] | 1d? | n/a | 🔵1 |

### 🔵 3 - Research: Security / compliance / access-control

- **Target date:** n/a
- **Estimate:** 1d (low confidence): Not estimated: not detailed.
- **Findings closed:** 🔴 0 · 🟡 0 · 🔵 1

**Executive summary:** 1 finding (AT-8). Not investigated yet, so no fix or risk is proposed; detail the action to get them.

**Description**

1. Detail this action (refine) so that its findings, records and scopes are investigated.

**Affected Elements**

- none documented

**How-to guides**

- none documented

**How to Test**

-

#### Analysis

**Grounding:** Needs research (no clear reference found to propose a fix). Listed only: the analysis did not detail this group (not detailed).

**Resources**

- none documented

**Root cause:** -

**Grouping reasoning:** -

**Can the team do this?** -

**Doubts:** not detailed

**Not available:** none

#### Related Findings (closed when this action is done)

| Finding | Type | System | Severity | State | Target | Resource | Description |
| --- | --- | --- | --- | --- | --- | --- | --- |
| AT-8 (link unavailable) | compliance | audit-tool | medium | open | - | access-control | - |

## Template limits

Caps of the template for each section, to review against the longest text written in this plan.

| Section | Field | Cap (words) | Longest in this plan |
| --- | --- | --- | --- |
| Plan | executive_summary (whole plan) | 79 | 26 |
| Details (chat.md table) | details | 40 | 19 |
| Executive summary | executive_summary | 49 | 19 |
| Description | description | 200 | 32 |
| Affected Elements | affected_elements | 300 | 7 |
| How-to guides | how_to_guides | 150 | 5 |
| How to Test | how_to_test | 30 | 15 |
| Analysis: Grounding | grounding | 100 | 11 |
| Analysis: Root cause | root_cause | 40 | 12 |
| Analysis: Grouping reasoning | grouping_reasoning | 40 | 0 |
| Analysis: Can the team do this? | can_team_do_it | 40 | 0 |
| Analysis: Doubts | doubts | 30 | 2 |
| Analysis: Not available | not_available | 60 | 6 |
| Depends on (reason) | depends_reason | 15 | 0 |
