---
name: agentme-edr-policy-129-external-request-fair-use
description: Caps skill-driven calls to external servers (curl, CLI, scripts, browser navigation) at 2 requests per second per host with one request in flight, lets a stricter provider or skill limit win, allows relaxing the cap only when the user explicitly asks for the current task, and defines rate-limit responses, the script throttle and the skill sections and tests that enforce it. Use when writing or running any skill that calls an API, scrapes a page, drives a browser or runs a CLI that reaches an external server.
apply-to: All skills and agents that make requests to external servers while executing a skill, in every scope that follows agentme
valid-from: 2026-12-18
---

# agentme-edr-policy-129: External request fair use

## Context and Problem Statement

Skills read from and write to external systems (APIs, web pages, browser sessions, CLIs). An agent in a loop can send hundreds of requests in seconds, pressure shared systems, get accounts throttled or blocked, and trip CAPTCHAs. Each skill handles this differently or not at all.

How many requests may skills send to an external server, and how is the limit enforced and relaxed?

## Decision Outcome

**At most 2 requests per second per host, one in flight, relaxed only when the user asks**

Every skill-driven call that leaves the machine follows one default cap. Scripts enforce it with a small throttle from the shared `skill-commons` library skill; ad-hoc calls follow the same limit by rule. The user can raise it for one task, never the agent.

### Details

Definitions:

- **Request**: one HTTP request, one CLI invocation that contacts an external server (e.g. `gh`, `az`), or one browser page navigation. Sub-resources a browser loads for a page are not counted.
- **Host**: the exact hostname of the target (`api.github.com` and `uploads.github.com` are two hosts).
- **Cap**: the default of 2 requests per second per host, meaning at least 500 ms between the starts of two requests to the same host, with one request in flight at a time.

#### 01-scope-and-exemptions

This policy MUST be applied only to operations a skill performs through `curl`, a first-party or other CLI, a skill script, or a browser (Playwright, CDP, `playwright-cli`) that reach an external server. It MUST NOT be applied to:

- calls to the local machine (`localhost`, `127.0.0.0/8`, `::1`), such as the CDP endpoint;
- adapters or connectors inside applications built with the agentme standards (they follow their own provider contracts);
- MCP and connector tool calls made by the agent harness.

Calls through a CLI count as soon as the CLI contacts an external server, including `git clone`, `git fetch` and `gh api`.

#### 02-default-cap

Every skill MUST keep at least 500 ms between the starts of two requests to the same host and MUST NOT run two requests to the same host at the same time. Requests to different hosts MAY run independently. Retries count as requests. There is no limit on the total number of requests per run.

#### 03-stricter-limit-wins

When a provider documents a stricter limit, or a skill defines a stricter spacing or a request budget (e.g. `get-web-search-contents` with 3 seconds between searches and a search cap), the stricter limit applies. The cap of rule 02 MUST NOT be used to loosen an existing stricter limit. A relaxation under rule 04 MUST NOT lift a stricter provider-documented limit the agent knows about.

#### 04-relaxation-only-on-user-request

The cap MUST be relaxed only when the user actively asks for a faster rate for the current task. The agent MUST NOT raise it on its own judgement, for example to finish sooner. When the user asks:

- the agent passes the requested value to the scripts as `--max-rps <n>` (requests per second, a number above 0);
- the relaxation applies only to the current task, is never stored in files, configuration or memory, and the next task starts at the default cap;
- there is no upper bound in the scripts, so the user's value is taken as given; the agent MAY warn when the value is above 10.

#### 05-rate-limit-responses

On HTTP 429, on HTTP 403 with a rate-limit message, or on the equivalent CLI error, a skill MUST wait the `Retry-After` time (5 seconds when absent), retry the same request once, and when it is limited again stop and report `rate-limited` to the user, who decides whether to wait longer. When `Retry-After` is above 60 seconds the skill MUST NOT wait; it reports `rate-limited` with the reset time at once. Skills MUST NOT retry in a loop.

#### 06-enforcement-in-scripts

Every skill script that makes external requests MUST wait on a per-host throttle before each request, in the single connector that performs the call (the adapter layer of [agentme-edr-126](126-pragmatic-hexagonal-architecture.md)), so no caller can bypass it.

The throttle MUST live in the library skill `skill-commons` (`scripts/src/throttle.ts`, exported through its `scripts/src/index.ts`) and be imported by each skill through `scripts/src/shared/skill-commons.ts` and `deps-scripts`, per [agentme-edr-005](../principles/005-skill-scripts-and-composition.md) rules 02 and 03; a skill MUST NOT keep its own copy. It MUST take its clock (`now`, `sleep`) as an injected dependency so tests never sleep, reserve each request slot synchronously so concurrent callers queue, skip local hosts (rule 01), take the skill's own usage-error factory for an invalid `--max-rps`, and be used by every script entry point.

Every script entry point that makes requests MUST accept `--max-rps <n>`, validate it, and exit with the skill's usage-error code (2, or 64 in `open-browser-playwright`) and a clear message for a missing value, zero, a negative number or a non-number. Skills with HTTP or CLI connectors MUST also apply rule 05 in the connector.

Reference implementation of the throttle core (the sleep for the computed delay is the only effect):

```ts
export const DEFAULT_MAX_RPS = 2;

export type Clock = { now: () => number; sleep: (ms: number) => Promise<void> };

export const createThrottle = (clock: Clock, maxRps: number = DEFAULT_MAX_RPS) => {
  const intervalMs = 1000 / maxRps;
  const nextFree = new Map<string, number>();
  return {
    wait: async (host: string): Promise<void> => {
      const start = Math.max(clock.now(), nextFree.get(host) ?? 0);
      nextFree.set(host, start + intervalMs);
      if (start > clock.now()) await clock.sleep(start - clock.now());
    },
  };
};
```

A skill with its own stricter spacing (rule 03) passes a lower rate or keeps its own pacing in addition to the throttle.

#### 07-enforcement-for-ad-hoc-calls

Agents MUST apply the same limit to calls that no script covers: `curl` and CLI commands typed by the agent, and browser navigations done through an attach session. They MUST run such calls to one host one after another, never in parallel, wait at least 500 ms between them (for example `sleep 0.5`), and apply rule 05 to rate-limit responses. Loops over a list of URLs or items MUST include the wait inside the loop body.

#### 08-skill-fair-use-section-and-tests

Every skill that makes external requests, directly or through scripts, MUST contain a `Fair use` section that links this policy, states how the skill enforces the cap and states its own stricter limits, if any. A skill that only activates other skills MUST list this policy in its `## References`.

Each skill with scripts MUST have unit tests for: the 500 ms spacing for one host, independence of different hosts, local hosts not throttled, `--max-rps` shortening the spacing, `--max-rps` validation, and rule 05 handling where the skill has an HTTP or CLI connector. Each `SKILL.test.md` MUST include a scenario asserting that the agent keeps the cap and adds `--max-rps` only when the user asks, per [agentme-edr-017](../principles/017-skill-testing.md).

## References

- [agentme-edr-127](127-external-system-adapter-skills.md) - external system adapter skills that make the calls this policy limits
- [agentme-edr-128](128-browser-automation-foundation.md) - browser navigations count as requests
- [agentme-edr-005](../principles/005-skill-scripts-and-composition.md) - shared scripts through a library skill, script tooling and tests
- [agentme-edr-126](126-pragmatic-hexagonal-architecture.md) - connectors as the single place that calls external servers
- [agentme-edr-017](../principles/017-skill-testing.md) - skill test scenarios
