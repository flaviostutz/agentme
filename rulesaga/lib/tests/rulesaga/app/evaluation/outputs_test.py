"""What rules conclude is checked against the catalog at run time."""

import dataclasses
from collections.abc import Callable
from datetime import date, datetime
from decimal import Decimal
from enum import IntEnum, StrEnum
from typing import Any, Literal

import pytest
from pydantic import BaseModel, ValidationError, create_model

from rulesaga.app.evaluation.ports import Evaluation
from rulesaga.app.facts.catalog import Catalog, validate_value
from rulesaga.app.facts.naming import InvalidFactError
from support import CATALOG, Case, order


class Rules:
    """Wants one payment with the given params, after an optional derived value per evaluation."""

    def __init__(self, params: dict[str, Any], derived: Callable[[int], Any] = lambda _: 1000) -> None:
        self.depends_on: dict[str, list[str]] = {}
        self.params, self.derived, self.calls = params, derived, 0

    def evaluate(self, facts: dict[str, Any]) -> Evaluation:
        self.calls += 1
        value = {"amount_minor": self.derived(self.calls)}
        clearance = {"name": "derived.approval.payment_clearance", "item": "o1", "value": value, "rule": "r"}
        task = {"name": "task.payment.charge", "item": "o1", "params": self.params, "rule": "r"}
        cancelled = facts["input"].get("order", {}).get("details", {}).get("value", {}).get("status") == "cancelled"
        if cancelled:
            return Evaluation([clearance, {"name": "goal.order.cancelled", "rule": "r"}], [])
        return Evaluation([clearance], [task])


@pytest.mark.parametrize("amount", [None, 10.5, "1000"])
def test_invalid_param_holds_the_session_with_evaluation_failed(amount):
    case = Case(engine=Rules({"amount_minor": amount}))

    assert case.input(order()) == []

    (issue,) = case.state["issues"]["issue.engine.rules"]["evaluation_failed"]
    assert issue["detail"].startswith("task.payment.charge item o1: ")
    assert "amount_minor" in issue["detail"]
    assert str(amount) not in issue["detail"]
    assert case.state["instances"] == {}


def test_invalid_derived_value_holds_the_session():
    case = Case(engine=Rules({"amount_minor": 1000}, derived=lambda _: "a lot"))

    assert case.input(order()) == []
    assert case.state["eval_failed"]


def test_temporary_invalid_value_in_an_intermediate_round_does_not_fail():
    case = Case(engine=Rules({"amount_minor": 1000}, derived=lambda call: "not yet" if call == 1 else 1000))

    assert case.input(order()) == [("submit", "payment")]
    assert not case.state["eval_failed"]


def test_cancel_while_outputs_are_invalid_keeps_tasks_and_raises_an_issue():
    rules = Rules({"amount_minor": 1000})
    case = Case(engine=rules)
    case.input(order())
    rules.derived = lambda _: None

    assert case.input(order(status="cancelled")) == []

    assert case.state["eval_failed"]
    assert case.state["goal"] is None
    assert [i["retired"] for i in case.state["instances"].values()] == [False]


class Method(StrEnum):
    CARD = "card"


class Dated(BaseModel):
    due: date
    method: Method


def test_date_and_enum_fields_are_accepted():
    validate_value(Dated, {"due": "2026-01-01", "method": "card"})  # inputs and replies go through here
    with pytest.raises(InvalidFactError):
        validate_value(Dated, {"due": "tomorrow", "method": "card"})

    charge = dataclasses.replace(CATALOG.tasks["task.payment.charge"], params_model=Dated)
    tasks = [charge, CATALOG.tasks["task.approval.review"]]
    catalog = Catalog(list(CATALOG.facts.values()), tasks, list(CATALOG.goals.values()))
    case = Case(engine=Rules({"due": "2026-01-01", "method": "card"}), catalog=catalog)

    assert case.input(order()) == [("submit", "payment")]


class Color(IntEnum):
    RED = 1


TYPES = (
    *(int, str, bool, date, datetime, Decimal, Method, Color, int | None, Literal["x"], list[int]),
    *(tuple[int, str], set[str], dict[int, str], dict[str, Any]),
)
VALUES = (
    *(0, 1, -1, 10**20, True, False, None, "", "1", "x", "card", "10.50", "2026-01-01", "2026-01-01T10:00:00Z"),
    *([], [1], ["a"], [1, "a"], {}, {"n": 1}, {"1": "a"}),
)


@pytest.mark.parametrize("kind", TYPES, ids=str)
def test_nothing_accepted_by_strict_python_validation_is_refused(kind):
    model = create_model("Model", field=(kind, ...))
    for value in VALUES:
        try:
            model.model_validate({"field": value}, strict=True)
        except ValidationError:
            continue
        validate_value(model, {"field": value})
