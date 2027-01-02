"""The catalog of a Temporal application: the rule contracts of regosaga plus how tasks and goals run."""

import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field, replace
from typing import Any, Self

from pydantic import BaseModel

from regosaga import (
    GOAL_FIELDS,
    FactType,
    InvalidFactError,
    TaskContract,
    attribute,
    split_name,
    validate_value,
)
from regosaga import Aggregate as RulesAggregate
from regosaga import Catalog as RulesCatalog
from regosaga import Goal as RulesGoal
from temposaga.app.facts.metrics import METRIC_TASK, lint_metric
from temposaga.app.saga.steps import STEPS

__all__ = [
    "GOAL_FIELDS",
    "OPERATIONS",
    "Aggregate",
    "Catalog",
    "FactType",
    "Goal",
    "Operation",
    "Retry",
    "TaskType",
    "attribute",
    "validate_value",
]

# operations of a task, as named in activity types, stops and history
OPERATIONS = ("submit", "poll", "poll_undo", "cancel", "compensate")
# options that only shape how a call is scheduled: changing them does not make a new build
_SCHEDULING = {"build": False}


# standard task queues by workload; other names are allowed. Workers see them as `<app>:<name>`
GENERAL = "general"  # mostly waiting: APIs, databases, light computation
CPU_BOUND = "cpu-bound"
MEM_BOUND = "mem-bound"  # such as image processing and OCR
CPU_BOUND_RULES = "cpu-bound:rules"  # rules only, for their own nodes
STANDARD_QUEUES = (GENERAL, CPU_BOUND, MEM_BOUND, CPU_BOUND_RULES)
CONTROL = "control"  # the queue of the control workflow
# operations that only ask or stop: they run on `general` unless the operation names a queue
LIGHT_OPERATIONS = ("poll", "poll_undo", "cancel")


# rules want this task to tag their session while they want it: nothing runs
TAG_TASK = "task.system.tag"
MAX_RULE_TAGS = 10  # the first ones in alphabetical order; labels have a size limit
MAX_TAG_CHARS = 50
_TAG_PART = r"[a-z][a-z0-9_./\-]*"
_TAG = re.compile(f"{_TAG_PART}:{_TAG_PART}")


def is_rule_tag(value: Any) -> bool:
    """`subject:name` in lower case, such as `order:large`."""
    return isinstance(value, str) and len(value) <= MAX_TAG_CHARS and bool(_TAG.fullmatch(value))


def _lint_tag(params: Mapping[str, Any]) -> list[str]:
    """`tag` must be told by the rule itself, wholly or at least its subject."""
    kind, value = params.get("tag") or ("", None)
    good = (kind == "string" and is_rule_tag(value)) or (kind == "prefix" and is_rule_tag(f"{value}:x"))
    if good and set(params) == {"tag"}:
        return []
    problem = (
        f'{TAG_TASK} takes params {{"tag": ...}} only, a literal "subject:name" or '
        'concat(":", ["subject", value]): lower case a-z 0-9 - _ . /, each side starting with a letter, '
        f"{MAX_TAG_CHARS} characters in all"
    )
    return [problem]


def check_queue(name: str) -> str:
    """Refuse a task queue name that cannot be used."""
    if not name or name != name.strip() or name == CONTROL:
        msg = f"invalid task queue {name!r}: {CONTROL!r} is reserved and a name cannot be empty"
        raise InvalidFactError(msg)
    return name


@dataclass(frozen=True)
class Retry:
    """How Temporal retries one call. Times are in seconds."""

    maximum_attempts: int = 1
    initial_interval: float = 1
    backoff: float = 2
    maximum_interval: float | None = None
    non_retryable: tuple[str, ...] = ()  # exception type names

    def __post_init__(self) -> None:
        if self.maximum_attempts < 1:  # Temporal takes 0 as forever
            msg = f"maximum_attempts must be at least 1: {self.maximum_attempts}"
            raise InvalidFactError(msg)
        if min(self.initial_interval, self.maximum_interval or 1) <= 0 or self.backoff < 1:
            msg = "retry intervals must be positive and backoff at least 1"
            raise InvalidFactError(msg)


@dataclass(frozen=True)
class Operation:
    """Temporal activity settings of one operation of a task. Times are in seconds; None means no limit.

    heartbeat: a call that does not report for this long counts as lost; a running call reports by itself three
    times in that time, unless its connector blocks the event loop.
    """

    start_to_close: float = 120
    schedule_to_close: float | None = None
    schedule_to_start: float | None = None
    heartbeat: float | None = 60
    retry: Retry | None = None
    task_queue: str = ""  # run this operation on another queue than its default

    def __post_init__(self) -> None:
        if self.task_queue:
            check_queue(self.task_queue)
        times = (self.start_to_close, self.schedule_to_close, self.schedule_to_start, self.heartbeat)
        if any(time is not None and time <= 0 for time in times):
            msg = "activity timeouts must be positive"
            raise InvalidFactError(msg)


@dataclass(frozen=True)
class TaskType(TaskContract):
    """A task contract of regosaga plus how Temporal runs it.

    mode: required. `sync`: `submit` answers with the result. `async`: `submit` is pending and the result
        comes later, by an event or a poll.
    supports_poll / supports_cancel / supports_compensate: which optional connector methods exist. By
        default `status` for everything but sync read-only tasks, `cancel` for async tasks and `compensate`
        for mutating ones. Only async read-only tasks may be without `status`.
    idempotent: the party never acts twice on one key, so calls that change something may be retried.
    task_queue: where `submit` and `compensate` run, by workload (`STANDARD_QUEUES`) or a queue of its own.
        `poll`, `poll_undo` and `cancel` run on `general` unless their `Operation` names a queue.
    operations: activity settings by operation (`OPERATIONS`); `poll_undo` defaults to those of `poll`.
    resend_after / resend_backoff: how long to wait before invoking again (default `poll_every`), and by how
        much the wait grows each time.
    compensation: `auto` or `approval`.
    on_change: for irreversible effects, `correction` (send again) or `approval`.
    max_sends: how often a request or an undo that never arrives is sent before an operator must approve.
    max_reply_bytes: a larger reply is reported and not stored; pass large bodies by reference.
    max_repeats: how often a day rules may ask again for the same item without any new input. More is taken
        for a loop, such as a rule that wants a payment only while there is none, and needs an approval.
    poll_backoff / poll_max: while the answers do not change, the time between status queries grows from
        `poll_every` by the factor `poll_backoff` (default 2; 1 keeps it fixed) up to `poll_max` seconds (default
        ten times `poll_every`, at most an hour). New evidence or an operator action starts again at `poll_every`.
        A lost webhook is noticed up to `poll_max` late, so keep it below the deadlines of the rules.
    allows_upstream_undo_first: who goes first when effects are undone. "Upstream" are the tasks this one was
        built on, directly or not, as derived from the rules. False, the default: they are undone only after this
        task is settled. True: they may be undone while this effect still exists. Set it on the task whose effect may
        be left behind, and only if the business accepts that, since a failing undo leaves it there.

        Example, charge the card then grant loyalty points, and the points system refuses to remove them:
        False: the refund waits until an operator resolves the points.
        True: the customer is refunded now; the points stay open as an issue.

        It only orders undos: it never starts, skips or cancels one. Waiting is by task type across the session,
        not by item. It has no effect on `read_only` or `irreversible` tasks, which never make others wait.
    """

    compensation: str = "auto"
    on_change: str = "correction"
    supports_cancel: bool | None = None
    supports_compensate: bool | None = None
    mode: str = ""
    supports_poll: bool | None = None
    idempotent: bool = False
    task_queue: str = field(default=GENERAL, metadata=_SCHEDULING)
    operations: Mapping[str, Operation] | None = field(default=None, metadata=_SCHEDULING)
    resend_after: float | None = field(default=None, metadata=_SCHEDULING)
    resend_backoff: float = field(default=1.0, metadata=_SCHEDULING)
    poll_every: float = 300
    poll_backoff: float = field(default=2.0, metadata=_SCHEDULING)
    poll_max: float | None = field(default=None, metadata=_SCHEDULING)
    visibility_delay: float = 30
    late_window: float | None = None  # how long the session stays open for late news; lint asks mutating tasks
    dispatch_delay: float = 0
    max_age: float = 86_400
    max_sends: int = 10
    max_reply_bytes: int = 100_000
    max_repeats: int = 10
    allows_upstream_undo_first: bool = False
    step: Callable[..., Any] | None = None

    def __post_init__(self) -> None:
        super().__post_init__()
        check_queue(self.task_queue)
        if self.compensation not in ("auto", "approval"):
            msg = f"unknown compensation {self.compensation!r} of {self.name}"
            raise InvalidFactError(msg)
        if self.on_change not in ("correction", "approval"):
            msg = f"unknown on_change {self.on_change!r} of {self.name}"
            raise InvalidFactError(msg)
        if (
            self.poll_every < 1
            or min(self.visibility_delay, self.late_window or 0, self.dispatch_delay, self.max_age) < 0
        ):
            msg = f"poll_every must be at least 1 second and other times not negative: {self.name}"
            raise InvalidFactError(msg)
        if min(self.max_sends, self.max_reply_bytes, self.max_repeats) < 1:
            msg = f"max_sends, max_reply_bytes and max_repeats must be at least 1: {self.name}"
            raise InvalidFactError(msg)
        if self.poll_backoff < 1 or (self.poll_max is not None and self.poll_max < self.poll_every):
            msg = f"poll_backoff must be at least 1 and poll_max at least poll_every: {self.name}"
            raise InvalidFactError(msg)
        self._check_operations()

    def _check_operations(self) -> None:
        if self.mode not in ("sync", "async"):
            msg = f"mode of {self.name} must be 'sync' or 'async': {self.mode!r}"
            raise InvalidFactError(msg)
        query = self.effect == "read_only" and self.mode == "sync"
        defaults = {
            "supports_poll": not query,
            "supports_cancel": self.mode == "async",
            "supports_compensate": self.effect == "mutating",
        }
        for name, value in defaults.items():
            if getattr(self, name) is None:
                object.__setattr__(self, name, value)
        if not self.supports_poll and self.effect != "read_only":
            msg = f"only read_only tasks may be without status: {self.name}"
            raise InvalidFactError(msg)
        if self.mode == "sync" and self.supports_cancel:
            msg = f"a sync task has nothing to cancel: {self.name}"
            raise InvalidFactError(msg)
        if (self.resend_after is not None and self.resend_after < 0) or self.resend_backoff < 1:
            msg = f"resend_after must not be negative and resend_backoff at least 1: {self.name}"
            raise InvalidFactError(msg)
        if unknown := sorted(set(self.operations or {}) - set(OPERATIONS)):
            msg = f"unknown operations {unknown} of {self.name}; use {', '.join(OPERATIONS)}"
            raise InvalidFactError(msg)
        unsafe = [
            op
            for op in ("submit", "cancel", "compensate")
            if self.retry(op).maximum_attempts > 1 and self.effect != "read_only" and not self.idempotent
        ]
        if unsafe:
            msg = f"retrying {unsafe} of {self.name} may act twice: declare idempotent=True if the party prevents it"
            raise InvalidFactError(msg)

    def operation(self, op: str) -> Operation:
        """Declared settings of one operation, or the defaults."""
        declared = self.operations or {}
        fallback = "poll" if op == "poll_undo" else op
        return declared.get(op) or declared.get(fallback) or Operation()

    def queue_of(self, op: str) -> str:
        """Task queue of one operation, without the application prefix."""
        return self.operation(op).task_queue or (GENERAL if op in LIGHT_OPERATIONS else self.task_queue)

    def retry(self, op: str) -> Retry:
        """Retries of one operation. By default only calls that change nothing are tried more than once."""
        query = op == "submit" and self.effect == "read_only" and self.mode == "sync"
        safe = query or op in ("poll", "poll_undo")
        return self.operation(op).retry or Retry(maximum_attempts=3 if safe else 1)

    def activity_settings(self, op: str) -> dict[str, Any]:
        """What the workflow needs to schedule one call, as data that is recorded in its history."""
        operation, retry = self.operation(op), self.retry(op)
        settings = {
            "queue": self.queue_of(op),
            "start_to_close": operation.start_to_close,
            "schedule_to_close": operation.schedule_to_close,
            "schedule_to_start": operation.schedule_to_start,
            "heartbeat": operation.heartbeat,
            "attempts": retry.maximum_attempts,
            "initial_interval": retry.initial_interval,
            "backoff": retry.backoff,
            "maximum_interval": retry.maximum_interval,
            "non_retryable": list(retry.non_retryable),
        }
        return {key: value for key, value in settings.items() if value}

    def poll_limit(self) -> float:
        """The longest time between two status queries."""
        if self.poll_max is not None:
            return self.poll_max
        return max(self.poll_every, min(10 * self.poll_every, 3600))

    def resend_delay(self, sent: int) -> int:
        """Seconds to wait before invoking again after `sent` calls."""
        first = self.poll_every if self.resend_after is None else self.resend_after
        # the exponent is bounded: max_sends ends the sending long before
        return int(min(first * self.resend_backoff ** min(max(sent - 1, 0), 30), 30 * 86_400))


@dataclass(frozen=True)
class Goal(RulesGoal):
    """A terminal outcome and the task types it keeps; all others are unwound."""

    keeps: tuple[str, ...] = ()


@dataclass(frozen=True)
class Aggregate(RulesAggregate):
    """What one aggregate owns.

    tags: search tags read from its facts, such as `{"customer_id": "input.order.details.customer_id"}`.
    """

    tasks: tuple[TaskType, ...] = ()
    goals: tuple[Goal, ...] = ()
    tags: Mapping[str, str] = field(default_factory=dict)


class Catalog(RulesCatalog):
    """The rules catalog, with the search tags and unwinding of a Temporal application."""

    unwinding_steps = STEPS
    signals = {TAG_TASK: _lint_tag, METRIC_TASK: lint_metric}  # noqa: RUF012 - read only
    tasks: dict[str, TaskType]
    goals: dict[str, Goal]

    def __init__(
        self,
        facts: list[FactType],
        tasks: list[TaskType],
        goals: list[Goal],
        data: Mapping[str, type[BaseModel]] | None = None,
    ) -> None:
        super().__init__(facts, tasks, goals, data)
        self.tags: dict[str, str] = {}
        self.tag_owners: list[tuple[str, str, str]] = []  # aggregate, key, path
        for goal in goals:
            if unknown := set(goal.keeps) - set(self.tasks):
                msg = f"invalid goal {goal.name}: unknown task types {sorted(unknown)}"
                raise InvalidFactError(msg)
        for name in self.tasks:
            split_name(name)

    @classmethod
    def from_aggregates(cls, *aggregates: Aggregate) -> Self:  # ty: ignore[incompatible-method-override]
        """The catalog of an application, each entry owned by the aggregate that lists it."""
        catalog = cls(
            [replace(fact, aggregate=a.name) for a in aggregates for fact in a.facts],
            [replace(task, aggregate=a.name) for a in aggregates for task in a.tasks],
            [replace(goal, aggregate=a.name) for a in aggregates for goal in a.goals],
            {a.name: a.data for a in aggregates if a.data},
        )
        catalog.tags = {key: path for a in aggregates for key, path in a.tags.items()}
        catalog.tag_owners = [(a.name, key, path) for a in aggregates for key, path in a.tags.items()]
        return catalog

    def declared(self) -> list[Any]:
        return [*super().declared(), self.tag_owners]

    def unwinds(self) -> list[tuple[str, str]]:
        return [(g.name, task) for g in self.goals.values() for task in self.tasks if task not in g.keeps]
