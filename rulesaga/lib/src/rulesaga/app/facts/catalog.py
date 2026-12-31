"""Catalog of facts, task types and goals."""

import hashlib
import json
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field, fields, is_dataclass, replace
from typing import Any

from pydantic import BaseModel, Field, ValidationError

from rulesaga.app.facts.naming import InvalidFactError, check_no_float, split_name


@dataclass(frozen=True)
class FactType:
    """An input or rule output fact.

    description: what the fact means, 6 to 49 words.
    aggregate: the folder that owns the fact; only its rules may produce it.
    keyed: an output fact with one entry per item, so `model` describes `value.items[id]`.
    published: rules of other aggregates may read it.
    """

    name: str
    model: type[BaseModel] | None = None
    description: str = ""
    aggregate: str = ""
    keyed: bool = False
    published: bool = False
    label: str = ""
    severity: str = "info"


# operations of a task, as named in activity types, stops and history
OPERATIONS = ("submit", "poll", "poll_undo", "cancel", "compensate")
# options that only shape how a call is scheduled: changing them does not make a new build
_SCHEDULING = {"build": False}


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

    def __post_init__(self) -> None:
        times = (self.start_to_close, self.schedule_to_close, self.schedule_to_start, self.heartbeat)
        if any(time is not None and time <= 0 for time in times):
            msg = "activity timeouts must be positive"
            raise InvalidFactError(msg)


# a call to a queue of its own fails when no worker takes it for this long
QUEUE_WAIT_SECONDS = 300


@dataclass(frozen=True)
class TaskType:
    """Contract of an external task.

    effect: `read_only`, `mutating` or `irreversible`.
    mode: required. `sync`: `submit` answers with the result. `async`: `submit` is pending and the result
        comes later, by an event or a poll.
    supports_poll / supports_cancel / supports_compensate: which optional connector methods exist. By
        default `status` for everything but sync read-only tasks, `cancel` for async tasks and `compensate`
        for mutating ones. Only async read-only tasks may be without `status`.
    idempotent: the party never acts twice on one key, so calls that change something may be retried.
    task_queue: serve the calls of this task from workers of their own.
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
    llm / human: used by the lint gate for LLM results.
    allows_upstream_undo_first: who goes first when effects are undone. "Upstream" are the tasks this one was
        built on, directly or not, as derived from the rules. False, the default: they are undone only after this
        task is settled. True: they may be undone while this effect still exists. Set it on the task whose effect may
        be left behind, and only if the business accepts that, since a failing undo leaves it there.

        Example, charge the card then grant loyalty points, and the points system refuses to remove them:
        False: the refund waits until an operator resolves the points.
        True: the customer is refunded now; the points stay open as an issue.

        It only orders undos: it never starts, skips or cancels one. Waiting is by task type across the session,
        not by item. It has no effect on `read_only` or `irreversible` tasks, which never make others wait.
    params_model: the `params` that rules give this task, checked by lint.
    description / aggregate: as in `FactType`; the aggregate also owns the connector of the task.
    published: which of its `task`, `reply`, `lifecycle` and `issue` facts other aggregates may read.
    """

    name: str
    description: str = ""
    aggregate: str = ""
    params_model: type[BaseModel] | None = None
    published: tuple[str, ...] = ()
    effect: str = "mutating"
    key_facts: tuple[str, ...] = ()
    reply_model: type[BaseModel] | None = None
    compensation: str = "auto"
    on_change: str = "correction"
    supports_cancel: bool | None = None
    supports_compensate: bool | None = None
    mode: str = ""
    supports_poll: bool | None = None
    idempotent: bool = False
    task_queue: str = field(default="", metadata=_SCHEDULING)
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
    llm: bool = False
    human: bool = False
    allows_upstream_undo_first: bool = False
    gates: tuple[str, ...] = ()
    step: Callable[..., Any] | None = None

    def __post_init__(self) -> None:
        if split_name(self.name)[0] != "task":
            msg = f"task type must be named task.<aggregate>.<name>: {self.name}"
            raise InvalidFactError(msg)
        if self.effect not in ("read_only", "mutating", "irreversible"):
            msg = f"unknown effect {self.effect!r} of {self.name}"
            raise InvalidFactError(msg)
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

    def retry(self, op: str) -> Retry:
        """Retries of one operation. By default only calls that change nothing are tried more than once."""
        query = op == "submit" and self.effect == "read_only" and self.mode == "sync"
        safe = query or op in ("poll", "poll_undo")
        return self.operation(op).retry or Retry(maximum_attempts=3 if safe else 1)

    def activity_settings(self, op: str) -> dict[str, Any]:
        """What the workflow needs to schedule one call, as data that is recorded in its history."""
        operation, retry = self.operation(op), self.retry(op)
        wait = operation.schedule_to_start or (QUEUE_WAIT_SECONDS if self.task_queue else None)
        settings = {
            "queue": self.task_queue,
            "start_to_close": operation.start_to_close,
            "schedule_to_close": operation.schedule_to_close,
            "schedule_to_start": wait,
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
class Goal:
    """A terminal outcome and the task types it keeps; all others are unwound.

    priority: when several goals hold at once, the lowest number wins; no two goals share one.
    model: further aspects of the outcome, given by the rule as the goal's `value`.
    """

    name: str
    keeps: tuple[str, ...] = ()
    description: str = ""
    aggregate: str = ""
    published: bool = False
    priority: int | None = None
    model: type[BaseModel] | None = None


GOAL_FIELDS = ("priority", "overrode")  # written by the engine into every goal fact


@dataclass(frozen=True)
class Aggregate:
    """What one aggregate owns.

    tags: search tags read from its facts, such as `{"customer_id": "input.order.details.customer_id"}`.
    """

    name: str
    facts: tuple[FactType, ...] = ()
    tasks: tuple[TaskType, ...] = ()
    goals: tuple[Goal, ...] = ()
    tags: Mapping[str, str] = field(default_factory=dict)


def attribute(description: str, **options: Any) -> Any:
    """A model attribute. Its description says why it matters to the business and to the customer."""
    return Field(description=description, **options)


class Catalog:
    """Every fact, task type and goal a ruleset may use."""

    def __init__(self, facts: list[FactType], tasks: list[TaskType], goals: list[Goal]) -> None:
        self.facts = {f.name: f for f in facts}
        self.tasks = {t.name: t for t in tasks}
        self.goals = {g.name: g for g in goals}
        self.tags: dict[str, str] = {}
        self.tag_owners: list[tuple[str, str, str]] = []  # aggregate, key, path
        for name in self.facts:
            split_name(name)
        for goal in goals:
            unknown = set(goal.keeps) - set(self.tasks)
            if unknown or split_name(goal.name)[0] != "goal":
                msg = f"invalid goal {goal.name}: unknown task types {sorted(unknown)}"
                raise InvalidFactError(msg)

    @classmethod
    def from_aggregates(cls, *aggregates: Aggregate) -> "Catalog":
        """The catalog of an application, each entry owned by the aggregate that lists it."""
        catalog = cls(
            [replace(fact, aggregate=a.name) for a in aggregates for fact in a.facts],
            [replace(task, aggregate=a.name) for a in aggregates for task in a.tasks],
            [replace(goal, aggregate=a.name) for a in aggregates for goal in a.goals],
        )
        catalog.tags = {key: path for a in aggregates for key, path in a.tags.items()}
        catalog.tag_owners = [(a.name, key, path) for a in aggregates for key, path in a.tags.items()]
        return catalog

    def digest(self) -> str:
        """Changes with anything declared here; the build records it and the engine compares it at startup.

        Functions count by name only: a changed body of a step is not seen.
        """
        declared = [self.facts, self.tasks, self.goals, self.tag_owners]
        text = json.dumps(_plain(declared), sort_keys=True)
        return hashlib.sha256(text.encode()).hexdigest()[:16]

    def validate_input(self, name: str, value: Any) -> None:
        """Raise InvalidFactError when an input is undeclared or breaks its schema."""
        fact = self.facts.get(name)
        if fact is None or split_name(name)[0] != "input":
            msg = f"undeclared input fact: {name}"
            raise InvalidFactError(msg)
        validate_value(fact.model, value)


def _plain(value: Any) -> Any:
    """A declaration as data that reads the same in every process."""
    if isinstance(value, type):
        return value.model_json_schema() if issubclass(value, BaseModel) else value.__qualname__
    if is_dataclass(value):
        return {f.name: _plain(getattr(value, f.name)) for f in fields(value) if f.metadata.get("build", True)}
    if isinstance(value, Mapping):
        return {str(key): _plain(item) for key, item in value.items()}
    if isinstance(value, list | tuple):
        return [_plain(item) for item in value]
    if callable(value):
        return getattr(value, "__qualname__", type(value).__qualname__)
    return value


def validate_value(model: type[BaseModel] | None, value: Any) -> None:
    """Validate a value against a schema and the no-float rule.

    Values are JSON data, so they are validated as JSON: still strict, but a date or an enum is read from text.
    """
    check_no_float(value)
    if model is None:
        return
    try:
        model.model_validate_json(json.dumps(value), strict=True)
    except ValidationError as error:
        # field locations only: values may hold personal data
        fields = sorted({".".join(str(part) for part in item["loc"]) for item in error.errors()})
        msg = f"schema mismatch in fields {fields}"
        raise InvalidFactError(msg) from error
    except Exception as error:
        msg = f"schema check failed: {type(error).__name__}"  # a project validator may raise anything
        raise InvalidFactError(msg) from error
