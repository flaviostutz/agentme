"""A party that carries out only part of a request (agentme-edr-134 state `partial`)."""

from typing import Any

from rulesaga.app.operations.views import actions
from rulesaga.app.saga.contract import Status
from support import Case, order

PART: dict[str, Any] = {"external_id": "p1", "output": {"payment_id": "p1"}}


def partly_charged() -> Case:
    case = Case()
    assert case.input(order()) == [("submit", "payment")]
    assert case.outcome("submit", Status.PARTIAL, **PART) == []
    return case


def kinds_of_issues(case: Case) -> list[str]:
    facts = case.facts["issue"].get("payment", {}).get("charge", {"value": {"items": {}}})
    return [event["kind"] for item in facts["value"]["items"].values() for event in item["events"]]


def replies(case: Case) -> dict:
    return case.facts["reply"].get("payment", {}).get("charge", {}).get("value", {}).get("items", {})


def test_partial_on_a_wanted_task_raises_an_issue_and_hides_the_reply():
    case = partly_charged()
    assert kinds_of_issues(case) == ["partial_effect"]
    assert replies(case) == {}
    assert case.state["goal"] is None


def test_operator_accepts_the_part_and_rules_get_the_reply():
    case = partly_charged()
    case.run(case.event(kind="approve", instance=case.instance(), actor="ana"))
    assert kinds_of_issues(case) == []
    assert replies(case) == {"o1": {"payment_id": "p1"}}


def test_resolving_without_a_decision_keeps_the_issue():
    case = partly_charged()
    case.run(case.event(kind="resolve", instance=case.instance(), actor="ana"))
    assert kinds_of_issues(case) == ["partial_effect"]


def test_operator_undoes_the_part():
    case = partly_charged()
    commands = case.run(case.event(kind="undo", instance=case.instance(), actor="ana"))
    assert ("compensate", "payment") in commands


def test_partial_on_a_retired_task_is_compensated_without_an_issue():
    case = Case()
    case.input(order())
    assert case.input(order(status="cancelled")) == [("cancel", "payment")]
    assert case.outcome("cancel", Status.PARTIAL, **PART) == [("compensate", "payment")]
    assert "partial_effect" not in kinds_of_issues(case)


def test_partial_undo_raises_an_issue():
    case = Case()
    case.input(order())
    case.paid()
    case.input(order(status="cancelled"))
    assert case.outcome("compensate", Status.PARTIAL, external_id="r1") == []
    assert kinds_of_issues(case) == ["compensation_failed"]


def test_accept_and_undo_are_offered_for_a_part():
    case = partly_charged()
    offered = {a["action"]: a for a in actions(case.state, case.catalog)}
    assert offered["approve"]["instances"] == [case.instance()]
    assert offered["undo"]["instances"] == [case.instance()]


def test_settle_is_refused_while_the_part_is_wanted():
    case = partly_charged()
    # settling would retire the task, and the rules would then ask for the whole amount on top of the part
    assert case.run(case.event(kind="settle", instance=case.instance(), actor="ana")) == []
    assert kinds_of_issues(case) == ["partial_effect"]
    assert len(case.state["instances"]) == 1
