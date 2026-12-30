"""Catalog of facts, task types and goals."""

import hashlib
import json
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field, fields, is_dataclass, replace
from typing import Any

from pydantic import BaseModel, Field, ValidationError

from stateful_rules.app.facts.naming import InvalidFactError, check_no_float, split_name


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


@dataclass(frozen=True)
class TaskType:
    """Contract of an external task.

    effect: `read_only`, `mutating` or `irreversible`.
    compensation: `auto` or `approval`.
    on_change: for irreversible effects, `correction` (send again) or `approval`.
    max_sends: how often a request or an undo that never arrives is sent before an operator must approve.
    max_reply_bytes: a larger reply is reported and not stored; pass large bodies by reference.
    max_repeats: how often a day rules may ask again for the same item without any new input. More is taken
        for a loop, such as a rule that wants a payment only while there is none, and needs an approval.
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
    supports_cancel: bool = True
    supports_compensate: bool = True
    poll_every: float = 300
    visibility_delay: float = 30
    late_window: float = 0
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
        if self.poll_every < 1 or min(self.visibility_delay, self.late_window, self.dispatch_delay, self.max_age) < 0:
            msg = f"poll_every must be at least 1 second and other times not negative: {self.name}"
            raise InvalidFactError(msg)
        if min(self.max_sends, self.max_reply_bytes, self.max_repeats) < 1:
            msg = f"max_sends, max_reply_bytes and max_repeats must be at least 1: {self.name}"
            raise InvalidFactError(msg)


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
    """What one aggregate owns. `glossary` defines every word used in its names and attributes.

    tags: search tags read from its facts, such as `{"customer_id": "input.order.details.customer_id"}`.
    """

    name: str
    facts: tuple[FactType, ...] = ()
    tasks: tuple[TaskType, ...] = ()
    goals: tuple[Goal, ...] = ()
    glossary: Mapping[str, str] = field(default_factory=dict)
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
        self.glossary: dict[str, Mapping[str, str]] = {}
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
        catalog.glossary = {a.name: a.glossary for a in aggregates}
        catalog.tags = {key: path for a in aggregates for key, path in a.tags.items()}
        catalog.tag_owners = [(a.name, key, path) for a in aggregates for key, path in a.tags.items()]
        return catalog

    def digest(self) -> str:
        """Changes with anything declared here; the build records it and the engine compares it at startup.

        Functions count by name only: a changed body of a step is not seen.
        """
        declared = [self.facts, self.tasks, self.goals, self.glossary, self.tag_owners]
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
        return {f.name: _plain(getattr(value, f.name)) for f in fields(value)}
    if isinstance(value, Mapping):
        return {str(key): _plain(item) for key, item in value.items()}
    if isinstance(value, list | tuple):
        return [_plain(item) for item in value]
    if callable(value):
        return getattr(value, "__qualname__", type(value).__qualname__)
    return value


def validate_value(model: type[BaseModel] | None, value: Any) -> None:
    """Validate a value against a schema and the no-float rule."""
    check_no_float(value)
    if model is None:
        return
    try:
        model.model_validate(value, strict=True)
    except ValidationError as error:
        # field locations only: values may hold personal data
        fields = sorted({".".join(str(part) for part in item["loc"]) for item in error.errors()})
        msg = f"schema mismatch in fields {fields}"
        raise InvalidFactError(msg) from error
    except Exception as error:
        msg = f"schema check failed: {type(error).__name__}"  # a project validator may raise anything
        raise InvalidFactError(msg) from error
