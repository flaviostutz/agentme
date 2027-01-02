"""Fact and item naming rules."""

import hashlib
import json
import re
from collections.abc import Iterator, Mapping
from typing import Any

FACT_TYPES = ("input", "data", "reply", "task", "lifecycle", "issue", "derived", "goal", "alarm", "timer")
# the types that are a key of the facts document; inputs sit directly under their aggregate, data is apart
DOCUMENT_TYPES = tuple(kind for kind in FACT_TYPES if kind not in ("input", "data"))
# names a fact path starts with, or that Rego or the library use: no aggregate may take one
RESERVED_AGGREGATES = (*FACT_TYPES, "system", "rules", "lib", "facts")
RULE_WRITABLE = ("derived", "task", "goal", "alarm", "timer")
MAX_ID_LENGTH = 64

NAME_PARTS = 3  # type.aggregate.name
ENGINE_ISSUES = "issue.engine.rules"
INGEST_ISSUES = "issue.engine.ingest"

_FACT_NAME = re.compile(rf"^({'|'.join(FACT_TYPES)})\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$")
_ITEM_ID = re.compile(r"^[A-Za-z0-9_-]+$")


class InvalidFactError(ValueError):
    """A fact name, item id or value breaks the fact rules."""


def split_name(name: str) -> tuple[str, str]:
    """Return (type, `aggregate.name`) of a `type.aggregate.name` fact name."""
    if not _FACT_NAME.fullmatch(name):
        msg = f"invalid fact name: {name!r}"
        raise InvalidFactError(msg)
    fact_type, domain = name.split(".", 1)
    return fact_type, domain


def aggregate_of(name: str) -> str:
    """The aggregate segment of a fact name."""
    return split_name(name)[1].split(".")[0]


def fact_of(path: str) -> str:
    """The fact name a dotted `type.aggregate.name.attribute` path starts with."""
    return ".".join(path.split(".")[:NAME_PARTS])


def fact_path(name: str) -> tuple[str, ...]:
    """Where rules read a fact: `input.<path>`, or `<path>` itself for data."""
    parts = tuple(name.split("."))
    return parts[1:] if parts[0] == "input" else parts


def name_of(path: tuple[str | None, ...]) -> str | None:
    """The fact a path of `fact_path` form starts with; None when it does not name one literally."""
    if not path:
        return None
    parts = path if path[0] in FACT_TYPES else ("input", *path)
    head = parts[:NAME_PARTS]
    if len(head) < NAME_PARTS or any(part is None for part in head):
        return None
    return ".".join(str(part) for part in head)


def get_fact(facts: Mapping[str, Any], name: str) -> Any:
    """The value of a fact in a facts document; KeyError when it is absent."""
    value: Any = facts
    for part in fact_path(name):
        value = value[part]
    return value


def put_fact(facts: dict[str, Any], name: str, value: Any) -> None:
    """Set the value of a fact in a facts document."""
    *parents, last = fact_path(name)
    node = facts
    for part in parents:
        node = node.setdefault(part, {})
    node[last] = value


def facts_of_type(facts: Mapping[str, Any], kind: str) -> Iterator[tuple[str, Any]]:
    """(fact name, value) of every fact of one type in a facts document."""
    inputs = {a: named for a, named in facts.items() if a not in FACT_TYPES}
    groups = inputs if kind == "input" else facts.get(kind, {})
    for aggregate, named in groups.items():
        for short, value in named.items():
            yield f"{kind}.{aggregate}.{short}", value


def check_item_id(item: str) -> str:
    """Validate a business id used as item key or session id."""
    if len(item) > MAX_ID_LENGTH or not _ITEM_ID.fullmatch(item):
        msg = f"invalid id: {item!r}"
        raise InvalidFactError(msg)
    return item


def fingerprint(params: Any) -> str:
    """Short hash of what a request asks for; part of its key, so one key never stands for two amounts."""
    return hashlib.sha256(json.dumps(params, sort_keys=True).encode()).hexdigest()[:8]


def check_no_float(value: Any, path: str = "value") -> None:
    """Reject binary floats anywhere in a fact value (money must be exact)."""
    if isinstance(value, float):
        msg = f"float not allowed at {path}; use integers in minor units or decimal strings"
        raise InvalidFactError(msg)
    if isinstance(value, dict):
        for key, child in value.items():
            check_no_float(child, f"{path}.{key}")
    if isinstance(value, list):
        for index, child in enumerate(value):
            check_no_float(child, f"{path}[{index}]")
