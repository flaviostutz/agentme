"""Shared helpers: the fixture shop and the facts of one of its orders."""

from pathlib import Path
from typing import Any

from shop.catalog import MODELS as CATALOG

from regosaga import Ruleset

FIXTURES = Path(__file__).parent / "fixtures"
RULES = FIXTURES / "shop"
SCENARIOS = FIXTURES / "tests" / "shop"
RULESET = Ruleset(RULES, CATALOG, processes=1)

__all__ = ["CATALOG", "FIXTURES", "RULES", "RULESET", "SCENARIOS", "order", "record", "reply", "with_input"]


def order(amount: int = 1000, status: str = "open") -> dict[str, Any]:
    return {"order_id": "o1", "amount_minor": amount, "status": status}


def with_input(facts: dict[str, Any], name: str, value: dict[str, Any]) -> dict[str, Any]:
    """A copy of the facts with one input fact, such as `order.details`."""
    aggregate, short = name.split(".")
    return {**facts, aggregate: {**facts.get(aggregate, {}), short: value}}


def _with(facts: dict[str, Any], kind: str, task: str, value: dict[str, Any]) -> dict[str, Any]:
    aggregate, short = task.split(".")
    return {**facts, kind: {**facts.get(kind, {}), aggregate: {short: {"o1": value}}}}


def record(facts: dict[str, Any], task: str, status: str = "pending") -> dict[str, Any]:
    """A copy of the facts with the record of one task of order o1, as a runtime keeps it."""
    return _with(facts, "task", task, {"status": status})


def reply(facts: dict[str, Any], task: str, value: dict[str, Any]) -> dict[str, Any]:
    """A copy of the facts with the answer to one task of order o1."""
    return _with(facts, "reply", task, value)
