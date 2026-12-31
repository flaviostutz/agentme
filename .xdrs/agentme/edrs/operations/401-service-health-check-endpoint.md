---
name: agentme-edr-policy-401-service-health-check-endpoint
description: Defines the required /health (readiness and dependency status) and /live (process reachability) endpoint contracts. Use when implementing or reviewing service health, readiness or liveness endpoints.
apply-to: Service projects with health endpoints
valid-from: 2026-05-25
---

# agentme-edr-policy-401: Service health check endpoint

## Context and Problem Statement

Services in distributed environments need standardized health endpoints so load balancers, orchestrators, and monitoring systems can determine availability and readiness. Without consistent health checks, infrastructure cannot make informed routing decisions and operational teams lack visibility into dependency status.

How should services expose their health status and validate operational readiness?

## Decision Outcome

**`/health` for readiness with dependency validation, `/live` for process reachability**

All services **MUST** expose a `GET /health` endpoint that validates dependencies using read-only operations and returns structured status with appropriate HTTP codes, and a `GET /live` endpoint that only shows the process is running and reachable.

### Details

**`/health` contract:**

| Aspect | Requirement |
|--------|-------------|
| Path | `/health` |
| Method | `GET` |
| Authentication | None (publicly accessible) |
| Timeout | 30 seconds maximum |

**HTTP status codes:**

| Code | State | Infrastructure action |
|------|-------|-----------------------|
| `200` | `OK` | Route traffic normally |
| `210` | `WARNING` | Route normally, trigger alerts |
| `503` | `ERROR` | Remove from load balancer rotation |

A **main flow** is a use case the service exists to serve. Durable means are queues, outboxes or workflows that keep the work and finish it later.

- `OK`: all dependencies healthy within expected thresholds
- `WARNING`: degraded, but at least one main flow runs, or work is kept by durable means; applies to internal and external dependencies
- `ERROR`: no main flow can run and no durable means keeps the work

**`/live` contract:** `GET /live`, no authentication, MUST return `200` while the process runs and answers requests. It MUST NOT check dependencies or readiness. Use it for liveness probes and reachability "ping" checks.

**Response body:**
```json
{ "health": "OK|WARNING|ERROR", "latencyMs": 156, "message": "All dependencies operational" }
```

- `health` (required): overall state — `OK`, `WARNING`, or `ERROR`
- `latencyMs` (required): total milliseconds to run all checks
- `message` (required): human-readable summary; MUST NOT expose credentials, internal IPs, or stack traces

**Dependency validation rules:**

- Check all dependencies, internal and external, (databases, downstream APIs, queues, caches) using read-only operations (e.g., `SELECT 1`, lightweight GET, connection ping)
- **MUST NOT** execute write operations or create side effects
- Elevated but acceptable response times are `WARNING`
- The service status MUST be computed from the effect on main flows, not from the worst single dependency

**Implementation guidelines:**

- Run dependency checks in parallel to minimize latency
- Cache check results for 5–10 seconds to avoid overwhelming dependencies
- Apply per-dependency timeouts (5–10 seconds each)
- Use circuit breaker patterns to fail fast on known-bad dependencies
- Log failures for debugging; avoid excessive logging on every successful check

**Integration points:**

- Load balancers: 30 s interval, 2 consecutive failures to mark unhealthy, 2 successes to restore
- Container orchestrators (ECS, Kubernetes): use `/live` for liveness probes and `/health` for readiness probes
- Monitoring: periodic polling with alerts on `210` and `503` responses
- CI/CD: poll `/health` to confirm deployment success

**Unit testing and mocking strategy:** Each dependency checker MUST be injectable so unit tests can simulate `OK`, `WARNING`, and `ERROR` states independently without a real database or API. Integration tests MUST NOT mock dependency checkers — they MUST run against real dependencies to verify the wiring.

```typescript
// Good — injectable checkers and flows; unit test controls each state
function buildHealthHandler(checkers: DependencyChecker[], mainFlows: MainFlow[]) {
  return async () => {
    const results = await Promise.all(checkers.map(c => c.check()));
    const down = new Set(results.filter(r => r.status === "ERROR").map(r => r.name));
    const canRun = (f: MainFlow) => f.requires.every(d => !down.has(d));
    const degraded = results.some(r => r.status !== "OK");
    const health = !mainFlows.some(canRun) ? "ERROR" : degraded ? "WARNING" : "OK";
    return { health };
  };
}

// `requires` lists only the dependencies with no durable means
it("returns ERROR when no main flow can run", async () => {
  const handler = buildHealthHandler(
    [{ check: async () => ({ name: "db", status: "ERROR" }) }],
    [{ name: "checkout", requires: ["db"] }],
  );
  expect((await handler()).health).toBe("ERROR");
});
```

Services MUST NOT omit health checks. `/health` MUST NOT be a simple ping returning 200 without dependency validation; that role belongs to `/live`.

## References

- [agentme-edr-133](../application/133-integration-resilience-and-operations.md) - Degraded behaviour of external integrations
- [Health Check Response Format for HTTP APIs (IETF draft)](https://datatracker.ietf.org/doc/html/draft-inadarei-api-health-check)
- [AWS ALB Health Checks](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/target-group-health-checks.html)
