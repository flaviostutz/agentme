"""Catalog of facts, task types and goals."""

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field, replace
from typing import Any

from pydantic import BaseModel, Field, ValidationError

from stateful_rules.app.facts.naming import InvalidFactError, check_no_float, split_name

# upgrades one stored value; None drops an input that no longer exists
Migration = Callable[[dict[str, Any]], dict[str, Any] | None]
# schema version -> name of a stored fact (`input.*` or `reply.*`) -> how to reach the next version
Migrations = Mapping[int, Mapping[str, Migration]]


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
    sample_reply: a typical good reply, used by `preview --follow` to look past this task.
    llm / human: used by the lint gate for LLM results.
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
    sample_reply: dict[str, Any] | None = None
    depends_on: tuple[str, ...] = ()
    llm: bool = False
    human: bool = False
    gates: tuple[str, ...] = ()
    step: Callable[..., Any] | None = None

    def __post_init__(self) -> None:
        if split_name(self.name)[0] != "task":
            msg = f"task type must be named task.<domain>: {self.name}"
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
        if self.sample_reply is not None:
            validate_value(self.reply_model, self.sample_reply)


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

    migrations: its part of each step of the application's schema version.
    """

    name: str
    facts: tuple[FactType, ...] = ()
    tasks: tuple[TaskType, ...] = ()
    goals: tuple[Goal, ...] = ()
    glossary: Mapping[str, str] = field(default_factory=dict)
    migrations: Migrations = field(default_factory=dict)


def attribute(use: str, business: str, customer: str, **options: Any) -> Any:
    """A model attribute with its meaning: how it is used, and what it means to business and customer."""
    return Field(description=use, json_schema_extra={"business": business, "customer": customer}, **options)


class Catalog:
    """Every fact, task type and goal a ruleset may use.

    schema_version: version of all data a session stores; raise it when an input or reply model changes.
    migrations: `migrations[n]` upgrades that data from schema n to n+1, and may be empty.
    """

    def __init__(
        self,
        facts: list[FactType],
        tasks: list[TaskType],
        goals: list[Goal],
        *,
        schema_version: int = 1,
        migrations: Migrations | None = None,
    ) -> None:
        self.schema_version = schema_version
        self.migrations: Migrations = migrations or {}
        self.facts = {f.name: f for f in facts}
        self.tasks = {t.name: t for t in tasks}
        self.goals = {g.name: g for g in goals}
        self.glossary: dict[str, Mapping[str, str]] = {}
        for name in self.facts:
            split_name(name)
        for goal in goals:
            unknown = set(goal.keeps) - set(self.tasks)
            if unknown or split_name(goal.name)[0] != "goal":
                msg = f"invalid goal {goal.name}: unknown task types {sorted(unknown)}"
                raise InvalidFactError(msg)
        self._check_dependencies()

    @classmethod
    def from_aggregates(cls, *aggregates: Aggregate, schema_version: int = 1) -> "Catalog":
        """The catalog of an application, each entry owned by the aggregate that lists it."""
        migrations: dict[int, dict[str, Migration]] = {}
        for aggregate in aggregates:
            for version, steps in aggregate.migrations.items():
                migrations.setdefault(version, {}).update(steps)
        catalog = cls(
            [replace(fact, aggregate=a.name) for a in aggregates for fact in a.facts],
            [replace(task, aggregate=a.name) for a in aggregates for task in a.tasks],
            [replace(goal, aggregate=a.name) for a in aggregates for goal in a.goals],
            schema_version=schema_version,
            migrations=migrations,
        )
        catalog.glossary = {a.name: a.glossary for a in aggregates}
        return catalog

    def _check_dependencies(self) -> None:
        """Tasks unwind in dependency order, so a cycle would wait for itself forever."""
        left = {name: set(task.depends_on) for name, task in self.tasks.items()}
        unknown = set().union(*left.values()) - set(left)
        if unknown:
            msg = f"depends_on names unknown task types {sorted(unknown)}"
            raise InvalidFactError(msg)
        while free := [name for name, needs in left.items() if not needs & set(left)]:
            for name in free:
                del left[name]
        if left:
            msg = f"depends_on is circular between {sorted(left)}"
            raise InvalidFactError(msg)

    def validate_input(self, name: str, value: Any) -> None:
        """Raise InvalidFactError when an input is undeclared or breaks its schema."""
        fact = self.facts.get(name)
        if fact is None or split_name(name)[0] != "input":
            msg = f"undeclared input fact: {name}"
            raise InvalidFactError(msg)
        validate_value(fact.model, value)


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
