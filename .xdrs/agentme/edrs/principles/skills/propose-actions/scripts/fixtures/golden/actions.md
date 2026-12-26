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

| # | Status | Action | Details | Est. | Complexity | Target date | Findings |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 🔴 | **[Disable TLS 1.0 and weak ciphers on the payments API](#-1---disable-tls-10-and-weak-ciphers-on-the-payments-api)** | One configuration change closes the certificate, protocol and cipher findings of the payments API. | 2d? | medium | 2026-05-04 (0d) | 🔴1🔴2🔵3 |

### 🔴 1 - Disable TLS 1.0 and weak ciphers on the payments API

**Executive summary:** One configuration change closes the certificate, protocol and cipher findings of the payments API.

- **Complexity:** medium — One file of one team, but a wrong cipher list can break partner clients.

**Description**

1. [Set the minimum protocol to TLS 1.2 in the payments API gateway configuration.](https://docs.example.invalid/tls-baseline)
2. [Replace the cipher list with the approved list of the platform guide.](https://docs.example.invalid/tls-baseline)
3. [Renew the gateway certificate.](../../../docs/guide.md)

**Affected Elements**

| Element | Where | Findings | Proposed change | Source |
| --- | --- | --- | --- | --- |
| payments-api gateway | tls section | - | min\_version 1.2 | [https://docs.example.invalid/tls-baseline](https://docs.example.invalid/tls-baseline) |

**How-to guides**

- [TLS baseline](https://docs.example.invalid/tls-baseline): approved cipher list

**How to Test**

[Run the TLS scan against the payments API and expect no protocol or cipher finding.](../../../docs/guide.md)

#### Context map

**Component:** payments-api gateway

**Architecture:** Public gateway that terminates TLS in front of the payments service.

```text
Finding: Disable TLS 1.0 and weak ciphers on t...
`-- Component: payments-api gateway
    |-- References: TLS baseline
    `-- Teams
        `-- Platform (owner)
```

**References**

| Kind | Reference | Applies |
| --- | --- | --- |
| platform | [TLS baseline](https://docs.example.invalid/tls-baseline) | Defines the protocol and the cipher list. |

**Teams**

| Team | Role | Source |
| --- | --- | --- |
| Platform | owner | [docs/guide.md](../../../docs/guide.md) |

**Verified against:** [docs/guide.md](../../../docs/guide.md)

#### Analysis

**Grounding:** Grounded (the procedure and values are stated by the references). The baseline guide lists the protocol and the ciphers.

**Root cause:** The gateway still uses the template configuration created before the security baseline.

#### Related Findings (closed when this action is done)

| Finding | Type | System | Severity | State | Target | Resource | Description |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CS-1 (link unavailable) | vulnerability | code-scanner | high | open | 2026-05-10 | payments-api | TLS 1.0 is still enabled |
| AT-7 (link unavailable) | vulnerability | audit-tool | high | open | 2026-05-04 | payments-api | - |
| CS-2 (link unavailable) | vulnerability | code-scanner | medium | open | 2026-07-01 | payments-api | - |

## Web

1 action · 🔴 0 · 🟡 0 · 🔵 1

| # | Status | Action | Details | Est. | Complexity | Target date | Findings |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | 🔵 | **[Find the owner of the unused checkout flag](#-2---find-the-owner-of-the-unused-checkout-flag)** | Nobody documented how flags are retired, so the owner and the procedure must be found first. | - | low? | n/a | 🔵1 |

### 🔵 2 - Find the owner of the unused checkout flag

**Executive summary:** Nobody documented how flags are retired, so the owner and the procedure must be found first.

- **Complexity:** low? — Only questions to the Web team; the flag may still be read by clients.

**Description**

1. Ask the Web team who owns the flag.
2. Find the procedure to retire a flag.

#### Analysis

**Grounding:** Needs research (no clear reference found to propose a fix). No guide for retiring feature flags was found in the policies.

**Not available**

- Procedure to retire a feature flag

#### Related Findings (closed when this action is done)

| Finding | Type | System | Severity | State | Target | Resource | Description |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CS-3 (link unavailable) | hygiene | code-scanner | low | in\_progress | - | checkout | - |

## Security

1 action · 🔴 0 · 🟡 0 · 🔵 1

| # | Status | Action | Details | Est. | Complexity | Target date | Findings |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 3 | 🔵 | **[NEEDS REFINING] [Security / compliance / access-control](#-3---security--compliance--access-control)** | NOT REFINED YET: misses information and in-depth analysis. Refine it to get the fix and the risk. | 1d? | medium? | n/a | 🔵1 |

### 🔵 3 - Security / compliance / access-control

> **NOT REFINED YET:** misses information and in-depth analysis. Refine it before doing the work.

**Description**

1. Detail this action (refine) so that its findings, records and scopes are investigated.

#### Related Findings (closed when this action is done)

| Finding | Type | System | Severity | State | Target | Resource | Description |
| --- | --- | --- | --- | --- | --- | --- | --- |
| AT-8 (link unavailable) | compliance | audit-tool | medium | open | - | access-control | - |
