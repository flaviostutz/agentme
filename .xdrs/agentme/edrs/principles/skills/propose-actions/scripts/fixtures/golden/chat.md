Full results: [chat.md](<RUN>/chat.md) · [actions.md](<RUN>/actions.md) · [actions.json](<RUN>/actions.json)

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
| 1 | 🔴 | **[Disable TLS 1.0 and weak ciphers on the payments API](<RUN>/actions.md#L32)** | One configuration change closes the certificate, protocol and cipher findings of the payments API. | 2d? | 2026-05-04 (0d) | 🔴1🔴2🔵3 |

## Web

1 action · 🔴 0 · 🟡 0 · 🔵 1

| # | Status | Action | Details | Est. | Target date | Findings |
| --- | --- | --- | --- | --- | --- | --- |
| 2 | 🔵 | **[Find the owner of the unused checkout flag](<RUN>/actions.md#L94)** | Nobody documented how flags are retired, so the owner and the procedure must be found first. | - | n/a | 🔵1 |

## Security

1 action · 🔴 0 · 🟡 0 · 🔵 1

| # | Status | Action | Details | Est. | Target date | Findings |
| --- | --- | --- | --- | --- | --- | --- |
| 3 | 🔵 | **Research: Security / compliance / access-control** | Listed only, not detailed. Detail it to get the fix and the risk. Needs: nothing. Done when: AT-8 close. [NEEDS REFINING] | 1d? | n/a | 🔵1 |

Full results: [chat.md](<RUN>/chat.md) · [actions.md](<RUN>/actions.md) · [actions.json](<RUN>/actions.json)
