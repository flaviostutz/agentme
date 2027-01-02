"""How one application runs on Temporal: its task queues and the limits of its workers.

Build one `TempoConfig` in an `adapters/` folder of the application and give it to `worker`, `Sessions` and
`Operations`. There it is not part of the Build ID, so replacing the workers of a version applies a change to
open sessions at once.
"""

import os
from collections.abc import Mapping
from dataclasses import dataclass, field

from temporalio.runtime import Runtime

from temposaga.adapters.temporal.metrics import metrics_runtime
from temposaga.app.facts.catalog import (
    CONTROL,
    CPU_BOUND,
    CPU_BOUND_RULES,
    GENERAL,
    MEM_BOUND,
    STANDARD_QUEUES,
    check_queue,
)

CALLS_PER_SESSION = 500  # Temporal advises at most this many pending activities in a workflow
SCHEDULE_TO_START = 3600.0
PASS_RETRY = 900
MAX_PENDING = 2000  # Temporal fails a workflow that has more activities pending


@dataclass(frozen=True)
class QueueConfig:
    """Limits of one task queue.

    max_concurrent: activities one worker process runs at once from this queue. By default 100, the number of
        CPUs for `cpu-bound` queues and 2 for `mem-bound`; the rules queue, unless it is `general`, gets the
        number of rules processes of the engine.
    max_per_second: activities started a second on the whole queue, enforced by the Temporal server. Give every
        worker of the queue the same value.
    schedule_to_start: a call that no worker takes for this many seconds was not sent; None waits for ever.
        Rules passes have `TempoConfig.pass_retry` instead.
    """

    max_concurrent: int | None = None
    max_per_second: float | None = None
    schedule_to_start: float | None = SCHEDULE_TO_START

    def __post_init__(self) -> None:
        values = (self.max_concurrent, self.max_per_second, self.schedule_to_start)
        if any(value is not None and value <= 0 for value in values):
            msg = "queue limits must be positive"
            raise ValueError(msg)


@dataclass(frozen=True)
class TempoConfig:
    """Topology and limits of one application.

    app: names the application; prefixes every task queue and names the worker deployment.
    rules_task_queue: where rules are evaluated. Open sessions follow a change at their next pass.
    queues: limits by queue name, without the prefix.
    calls_per_session: connector calls one session has running at once; the others wait in the workflow.
    pass_timeout: seconds one processing pass may take.
    pass_retry: seconds a failing pass is tried again, waiting for a worker included, before it is reported.
    shutdown_grace: seconds running activities get to finish when a worker stops.
    otlp_url: OpenTelemetry collector the SDK metrics are pushed to; `otlp_http` sends over HTTP.
    """

    app: str
    rules_task_queue: str = CPU_BOUND
    queues: Mapping[str, QueueConfig] = field(default_factory=dict)
    calls_per_session: int = CALLS_PER_SESSION
    pass_timeout: int = 60
    pass_retry: int = PASS_RETRY
    shutdown_grace: float = 0
    otlp_url: str = ""
    otlp_http: bool = False

    def __post_init__(self) -> None:
        if not self.app or self.app != self.app.strip() or set(self.app) & {".", ":"}:
            msg = f"app names the task queues and the deployment, without dots and colons: {self.app!r}"
            raise ValueError(msg)
        for name in (self.rules_task_queue, *self.queues):
            check_queue(name)
        if not 1 <= self.calls_per_session <= MAX_PENDING:
            msg = f"calls_per_session must be between 1 and {MAX_PENDING}: {self.calls_per_session}"
            raise ValueError(msg)
        if self.pass_timeout < 1 or self.shutdown_grace < 0 or self.pass_retry < self.pass_timeout:
            msg = "pass_timeout is at least 1 second, pass_retry at least pass_timeout and shutdown_grace not negative"
            raise ValueError(msg)

    def task_queue(self, name: str) -> str:
        """The name Temporal knows a queue by."""
        return f"{self.app}:{name}"

    @property
    def sessions_queue(self) -> str:
        """Where sessions live: every worker takes their workflow tasks."""
        return self.task_queue(GENERAL)

    @property
    def control_queue(self) -> str:
        """Its own queue: behind a backlog of sessions a stop could not be read, and would not hold."""
        return self.task_queue(CONTROL)

    def queue(self, name: str) -> QueueConfig:
        """Limits of a queue, or the defaults."""
        return self.queues.get(name) or QueueConfig()

    def concurrency(self, name: str, rules_processes: int | None = None) -> int:
        """Activities a worker process runs at once from a queue."""
        if found := self.queue(name).max_concurrent:
            return found
        if name == self.rules_task_queue and name != GENERAL and rules_processes:
            return rules_processes
        if name.startswith(CPU_BOUND):
            return os.cpu_count() or 1
        return 2 if name.startswith(MEM_BOUND) else 100

    def runtime(self) -> Runtime | None:
        """Runtime that pushes the SDK's metrics, for `Client.connect`; None without `otlp_url`."""
        if not self.otlp_url:
            return None
        return metrics_runtime(self.otlp_url, http=self.otlp_http)


# the configuration of the workers of this process, which their workflows read
_SERVING: dict[str, TempoConfig] = {}


def serve(config: TempoConfig) -> None:
    """Tell the workflows of this process how their application runs."""
    _SERVING[config.sessions_queue] = config


def serving(sessions_queue: str) -> TempoConfig:
    """Configuration of the application whose sessions live on this queue; the defaults for a replay."""
    return _SERVING.get(sessions_queue) or TempoConfig(app=sessions_queue.rsplit(":", 1)[0])


__all__ = [
    "CALLS_PER_SESSION",
    "CONTROL",
    "CPU_BOUND",
    "CPU_BOUND_RULES",
    "GENERAL",
    "MEM_BOUND",
    "STANDARD_QUEUES",
    "QueueConfig",
    "TempoConfig",
    "serve",
    "serving",
]
