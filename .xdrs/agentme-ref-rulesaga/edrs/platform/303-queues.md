---
name: agentme-ref-rulesaga-edr-policy-303-queues
description: Temporal task queue topology for stateful rules sessions - queues by workload (general, cpu-bound, mem-bound), routing of rules and task activities, worker clusters per environment, limits, rerouting and queue monitoring. Use when declaring a task queue, reviewing a connector, sizing or deploying workers.
apply-to: Stateful rules engines running on Temporal
valid-from: 2027-01-01
---

# agentme-ref-rulesaga-edr-policy-303: Task queues and workers

## Context and Problem Statement

Rules, API calls and heavy processing that share worker slots can starve each other of CPU or memory.

Which task queues does an application use, and which workers serve them?

## Decision Outcome

**Queues are chosen by workload. `general` is the default, rules run on `cpu-bound`, and every worker takes workflow tasks.** `temposaga` configures them with `TempoConfig`.

### Details

#### 01-queues-must-be-named-by-workload

A task SHOULD use one of these queues. A queue of its own MAY be used when none fits. `control` is reserved.

| Queue | Work | Activities per worker process | Infrastructure |
|---|---|---|---|
| `general` | mostly waiting: APIs, databases, light computation | 100 | ordinary |
| `cpu-bound` | heavy computation, and rules | number of CPUs | more CPUs |
| `mem-bound` | large memory, such as image processing and OCR | 2 | more memory |
| `cpu-bound:rules` | rules only, when they are critical | rules processes of the engine | its own nodes |

Temporal queue names MUST be `<application>:<queue>`, so that applications sharing a namespace never take each other's work. `TempoConfig.app` adds the prefix.

The queue that carries rules, unless it is `general`, runs as many activities at once as the engine has rules processes. Raise `processes` and `max_concurrent` together.

#### 02-activities-must-be-routed-as-follows

Workers and workflows MUST route each activity as follows.

| Activity | Queue |
|---|---|
| Workflow tasks | `general` |
| `rules:eval`, `rules:record_data` | `TempoConfig.rules_task_queue`, default `cpu-bound` |
| `task:<task type>:submit` and `compensate` | `TaskType.task_queue`, default `general` |
| `task:<task type>:poll`, `poll_undo`, `cancel` | `general`, unless their `Operation(task_queue=...)` says otherwise |
| Control workflow | `control` |

`<task type>` is written without its `task.` prefix, such as `task:payment.charge:submit`.

#### 03-a-connector-must-declare-the-queue-of-its-workload

A task whose connector needs much CPU or memory MUST declare a `cpu-bound`, `mem-bound` or own queue. Its connector MUST also run that work outside the asyncio event loop, in a process or an executor: a blocked loop stops the heartbeats, calls and workflow tasks of the whole worker, on any queue. Code review MUST check both.

#### 04-topology-should-follow-the-environment

| Environment | Topology |
|---|---|
| sbx, dev, tst | one process MAY serve every queue |
| acc, prd | SHOULD run separate worker clusters for `general` and `cpu-bound`, and one for `mem-bound` when used |
| acc, prd at small scale | MAY serve every queue from the same nodes |

Every queue in use SHOULD have at least two worker processes in production. A process MUST call `worker` once: by default it serves every queue of the catalog and the configuration, and `queues=[...]` limits it.

```python
worker(client, activities, TEMPO)                      # everything
worker(client, activities, TEMPO, queues=[MEM_BOUND])  # memory nodes
```

#### 05-configuration-must-be-code-in-an-adapters-folder

`TempoConfig` MUST be built in an `adapters/` folder, which is not part of the Build ID, and the same values MUST be given to workers, `Sessions` and `Operations`. Replacing the workers of a version then applies a change to open sessions, checked as in [agentme-ref-rulesaga-edr-policy-302](302-releases.md) rule `04`. A queue a task declares MAY be written as a string or a library constant (`MEM_BOUND`): both keep the Build ID.

Queue-wide rate limits (`QueueConfig.max_per_second`) MUST be the same on every worker of the queue.

#### 06-a-new-queue-must-be-served-before-it-is-used

Before configuration or a task moves work to another queue under the same Build ID, workers of that build MUST already poll the new queue. Otherwise Temporal may run the activity on another build that serves it, with other rules. Check with `temporal worker deployment describe-version`.

The old queue MUST stay served until nothing waits on it and every replaced worker is gone.

#### 07-unserved-queues-must-be-noticed

A call that no worker takes within `schedule_to_start` (default 3600 seconds, per queue) is not sent, and after `max_sends` needs an approval. A rules pass that no worker takes within `pass_retry` (default 900 seconds) records `rule_activity_failed`.

Production MUST alert on:

- `temporal_activity_schedule_to_start_latency` and `temporal_worker_task_slots_available`, which workers push when `TempoConfig.otlp_url` is set
- queue backlog from the metrics of the Temporal server or Temporal Cloud, where offered: workers do not publish it

`Operations.system()` shows the workers and backlog of every queue. Connector errors answered as `unknown` are not counted as failed activities.

## References

- [agentme-ref-rulesaga-edr-policy-301](301-runtime.md) - Temporal runtime
- [agentme-ref-rulesaga-edr-policy-302](302-releases.md) - Releases
- [Temporal SDK metrics](https://docs.temporal.io/references/sdk-metrics)
- [Temporal Worker Versioning](https://docs.temporal.io/worker-versioning)
