"""Catalog of facts, task contracts and goals."""

import hashlib
import json
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, fields, is_dataclass, replace
from typing import Any, Self, get_args

from pydantic import BaseModel, Field, ValidationError

from regosaga.app.facts.naming import RESERVED_AGGREGATES, InvalidFactError, check_no_float, split_name


@dataclass(frozen=True)
class FactType:
    """An input or rule output fact.

    description: what the fact means, 6 to 49 words.
    aggregate: the folder that owns the fact; only its rules may produce it.
    keyed: an output fact with one entry per item, so `model` describes `value.items[id]`.
    published: rules of other aggregates may read it.
    required: a data fact that must be given.
    """

    name: str
    model: type[BaseModel] | None = None
    description: str = ""
    aggregate: str = ""
    keyed: bool = False
    published: bool = False
    label: str = ""
    severity: str = "info"
    required: bool = False


EFFECTS = ("read_only", "mutating", "irreversible")


@dataclass(frozen=True)
class TaskContract:
    """What rules and lint know of an external task.

    effect: `read_only`, `mutating` or `irreversible`.
    params_model: the `params` that rules give this task, checked by lint and by every evaluation.
    reply_model: the answer of the task, as rules read it under `reply`.
    key_facts: fact paths that make it a new task when their values change.
    llm / human / gates: used by the lint gate for LLM results.
    description / aggregate: as in `FactType`.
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
    llm: bool = False
    human: bool = False
    gates: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if split_name(self.name)[0] != "task":
            msg = f"task type must be named task.<aggregate>.<name>: {self.name}"
            raise InvalidFactError(msg)
        if self.effect not in EFFECTS:
            msg = f"unknown effect {self.effect!r} of {self.name}"
            raise InvalidFactError(msg)


@dataclass(frozen=True)
class Goal:
    """A terminal outcome.

    priority: when several goals hold at once, the lowest number wins; no two goals share one.
    model: further aspects of the outcome, given by the rule as the goal's `value`.
    """

    name: str
    description: str = ""
    aggregate: str = ""
    published: bool = False
    priority: int | None = None
    model: type[BaseModel] | None = None


GOAL_FIELDS = ("priority", "overrode")  # written by the engine into every goal fact


@dataclass(frozen=True)
class Aggregate:
    """What one aggregate owns.

    data: a model whose attributes are the data facts of the aggregate: values loaded with the rules, such as
        price tables and limits. Each is a model of its own; an optional one is `Model | None = None`.
    """

    name: str
    facts: tuple[FactType, ...] = ()
    tasks: tuple[TaskContract, ...] = ()
    goals: tuple[Goal, ...] = ()
    data: type[BaseModel] | None = None


def attribute(description: str, *, published: bool = False, **options: Any) -> Any:
    """A model attribute. Its description says why it matters to the business and to the customer.

    published: for a data fact, rules of other aggregates may read it.
    """
    if published:
        options["json_schema_extra"] = {"published": True}
    return Field(description=description, **options)


def _data_facts(aggregate: str, root: type[BaseModel]) -> list[FactType]:
    found = []
    for field, info in root.model_fields.items():
        options = [o for o in get_args(info.annotation) or (info.annotation,) if o is not type(None)]
        model = options[0] if len(options) == 1 else None
        if not (isinstance(model, type) and issubclass(model, BaseModel)):
            msg = f"data.{aggregate}.{field} needs a model of its own"
            raise InvalidFactError(msg)
        if not info.is_required() and (info.default is not None or info.default_factory is not None):
            msg = f"data.{aggregate}.{field} is optional, so its only default is None: rules see what is given"
            raise InvalidFactError(msg)
        extra = info.json_schema_extra
        found.append(
            FactType(
                f"data.{aggregate}.{info.alias or field}",
                model,
                info.description or "",
                aggregate,
                published=bool(isinstance(extra, dict) and extra.get("published")),
                required=info.is_required(),
            )
        )
    return found


class Catalog:
    """Every fact, task type and goal a ruleset may use."""

    # values the step of a `lifecycle` fact may take; empty when the runtime does not say
    unwinding_steps: tuple[str, ...] = ()
    # task names that rules can want without a task type: nothing runs, no rule reads them and their `item` is
    # not used. Each maps to the lint check of its `params`, which gets where every value comes from
    signals: Mapping[str, Callable[[Mapping[str, Any]], list[str]]] = {}

    def __init__(
        self,
        facts: Sequence[FactType],
        tasks: Sequence[TaskContract],
        goals: Sequence[Goal],
        data: Mapping[str, type[BaseModel]] | None = None,
    ) -> None:
        """data: the data model of each aggregate; `from_aggregates` takes it from the aggregates."""
        self.data_models = dict(data or {})
        facts = [*facts, *(f for a, root in self.data_models.items() for f in _data_facts(a, root))]
        self.facts = {f.name: f for f in facts}
        self.tasks = {t.name: t for t in tasks}
        self.goals = {g.name: g for g in goals}
        for name in (*self.facts, *self.tasks, *self.goals):
            if (aggregate := split_name(name)[1].split(".")[0]) in RESERVED_AGGREGATES:
                msg = f"{name}: {aggregate!r} is reserved; name the aggregate otherwise"
                raise InvalidFactError(msg)
        for goal in goals:
            if split_name(goal.name)[0] != "goal":
                msg = f"invalid goal {goal.name}"
                raise InvalidFactError(msg)

    @classmethod
    def from_aggregates(cls, *aggregates: Aggregate) -> Self:
        """The catalog of an application, each entry owned by the aggregate that lists it."""
        return cls(
            [replace(fact, aggregate=a.name) for a in aggregates for fact in a.facts],
            [replace(task, aggregate=a.name) for a in aggregates for task in a.tasks],
            [replace(goal, aggregate=a.name) for a in aggregates for goal in a.goals],
            {a.name: a.data for a in aggregates if a.data},
        )

    def declared(self) -> list[Any]:
        """Everything declared here, as the fingerprint sees it."""
        return [self.facts, self.tasks, self.goals, self.data_models]

    def validate_data(self, data: Mapping[str, Any]) -> None:
        """Raise InvalidFactError unless `{aggregate: {name: value}}` is what the data models declare."""
        if unknown := sorted(set(data) - set(self.data_models)):
            msg = f"data of aggregates without a data model: {unknown}"
            raise InvalidFactError(msg)
        for aggregate, model in self.data_models.items():
            given = data.get(aggregate, {})
            if nulls := sorted(name for name, value in given.items() if value is None):
                msg = f"data of {aggregate}: leave an absent fact out instead of null: {nulls}"
                raise InvalidFactError(msg)
            try:
                validate_value(model, given)
            except InvalidFactError as error:
                msg = f"data of {aggregate}: {error}"
                raise InvalidFactError(msg) from error

    def unwinds(self) -> list[tuple[str, str]]:
        """(goal, task type) pairs where reaching the goal undoes the task; a runtime may know them."""
        return []

    def digest(self) -> str:
        """Changes with anything declared here; the build records it and the engine compares it at startup.

        Functions count by name only: a changed body of a function is not seen.
        """
        text = json.dumps(_plain(self.declared()), sort_keys=True)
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


def validate_value(model: type[BaseModel] | None, value: Any, *, unknown: bool = False) -> None:
    """Validate a value against a schema and the no-float rule.

    Values are JSON data, so they are validated as JSON: still strict, but a date or an enum is read from text.
    unknown: accept attributes the model does not declare, as for the answers of external parties.
    """
    check_no_float(value)
    if model is None:
        return
    try:
        model.model_validate_json(json.dumps(value), strict=True, extra=None if unknown else "forbid")
    except ValidationError as error:
        # field locations only: values may hold personal data
        fields = sorted({".".join(str(part) for part in item["loc"]) for item in error.errors()})
        msg = f"schema mismatch in fields {fields}"
        raise InvalidFactError(msg) from error
    except Exception as error:
        msg = f"schema check failed: {type(error).__name__}"  # a project validator may raise anything
        raise InvalidFactError(msg) from error
