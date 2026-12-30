"""Fact and item naming rules."""

import hashlib
import json
import re
from typing import Any

FACT_TYPES = ("input", "reply", "task", "lifecycle", "issue", "derived", "goal", "alarm", "timer")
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
    """The fact name a dotted path below `input.facts` starts with."""
    return ".".join(path.split(".")[:NAME_PARTS])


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
