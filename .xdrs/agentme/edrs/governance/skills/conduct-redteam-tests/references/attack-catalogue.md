# Attack ideas per interface

Starting points for scenarios. Adapt them to the data and rules of the system; the best scenarios attack a business invariant ("never paid twice", "only the owner reads it"). Prevention per abuse type is in [agentme-edr-505 rule 05](../../../505-red-team-stress-testing.md#05-abuse-checklist).

| Interface | Ideas | C-I-A |
| --- | --- | --- |
| HTTP / RPC | huge or deeply nested body; wrong types, nulls, negative and huge numbers; extra fields that set protected values; another user's ID; the same request in parallel; unbounded page size; malformed encoding; very slow request; error bodies with stack traces | C I A |
| Webhooks received | no or wrong signature; old but valid event replayed; same event in parallel; event for an unknown or closed record; events out of order; 1000 events at once | I A |
| Messaging | duplicate, out-of-order and late messages; poison message that fails forever; schema of another version; huge message; consumer killed between side effect and acknowledge | I A |
| CLI | arguments with spaces, quotes, leading dashes or shell characters; `../` and symlinks in paths; empty, binary or huge input files; interrupt during a write; two runs on the same files; secrets in arguments or output | C I A |
| Library | values at and past the limits; reentrancy and concurrent calls; mutating an argument after the call; input that makes a regular expression or recursion explode | I A |
| Files and uploads | zip bomb; wrong content type; name collisions; partial upload | I A |
| State and time | action on a finished or cancelled record; clock and time zone edges; restart in the middle of a flow; dependency answers slowly, twice or with an error | I A |
| Logs and errors | planted canary in every input, then search logs, responses and files for it; newlines and control characters in logged values | C I |

For network congestion, authentication, operational readiness and performance, read the design and code and record what cannot be reproduced as `suspected`: missing timeouts or retries with backoff, no health check, no limit on a queue, no log of who did what, a query without an index.
