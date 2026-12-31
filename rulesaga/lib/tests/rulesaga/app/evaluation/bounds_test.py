"""What an event may carry into a session: the limits found by attacking it."""

import json

import pytest

from rulesaga.app.evaluation.bounds import MAX_FULL_REF, MAX_REF, bounded, short_ref
from rulesaga.app.facts.naming import InvalidFactError, check_item_id, split_name
from support import Case, order

SURROGATE = "\ud800"


def noted(case: Case) -> list:
    (instance,) = [i for i in case.state["instances"].values() if i["type"] == "task.payment.charge"]
    return [a for a in instance["anomalies"] if a["kind"] == "reference_cut"]


def test_id_or_fact_name_with_a_trailing_newline_is_refused():
    with pytest.raises(InvalidFactError):
        check_item_id("o1\n")
    with pytest.raises(InvalidFactError):
        split_name("input.order.details\n")


def test_reference_at_the_limit_is_kept_as_it_is():
    case = Case()
    case.input(order())
    case.paid("r" * MAX_REF)
    assert case.state["instances"][case.instance()]["external_id"] == "r" * MAX_REF
    assert noted(case) == []


def test_longer_reference_is_cut_and_shown_once_with_the_full_one_until_resolved():
    case = Case()
    case.input(order())
    full = "r" * 400_000
    case.outcome("reply", "pending", external_id=full)
    case.outcome("reply", "pending", external_id=full)
    instance = case.state["instances"][case.instance()]
    assert instance["external_id"] == short_ref(full)
    assert len(instance["external_id"]) == MAX_REF
    (anomaly,) = noted(case)
    assert anomaly["full_external_id"] == full[:MAX_FULL_REF]
    assert len(json.dumps(case.state)) < 30_000
    case.run(case.event(kind="resolve", instance=case.instance(), actor="ana"))
    case.outcome("reply", "pending", external_id=full)
    assert noted(case) == [], "the same reference is not reported again"


def test_two_long_references_with_the_same_start_are_still_told_apart():
    case = Case()
    case.input(order())
    case.paid("r" * MAX_REF + "one")
    case.paid("r" * MAX_REF + "two")
    kinds = {a["kind"] for a in case.state["instances"][case.instance()]["anomalies"]}
    assert "duplicate_reply" in kinds


def test_report_of_a_party_is_trimmed_and_cleaned_never_refused():
    event = {"kind": "outcome", "external_id": "r" * 100_000, "detail": "d" + SURROGATE, "output": {"n": float("nan")}}
    taken = bounded(event)
    assert len(taken["external_id"]) == MAX_FULL_REF
    assert taken["detail"] == "d?"
    assert taken["output"] is None
    assert taken["unreadable"]
    assert bounded({"kind": "outcome", "output": {"a": [SURROGATE]}})["output"] == {"a": ["?"]}


@pytest.mark.parametrize(
    "given",
    [
        {"kind": "note", "text": SURROGATE},
        {"kind": "input", "value": {"order_id": SURROGATE}},
        {"kind": "note", "evidence": "e" * 501},
        {"kind": "resolve", "instance": "i" * 301},
        {"kind": "untag", "tags": [f"t{n}" for n in range(11)]},
        {"kind": "note", "id": "i" * 257},
    ],
)
def test_request_of_a_person_or_source_that_cannot_be_stored_is_refused(given):
    with pytest.raises(InvalidFactError):
        bounded(given)


def test_name_and_note_are_trimmed_and_the_audit_of_a_task_stays_small():
    taken = bounded({"kind": "note", "actor": "a" * 1_000, "text": "t" * 390_000})
    assert (len(taken["actor"]), len(taken["text"])) == (64, 500)
    case = Case()
    case.input(order())
    for _ in range(150):
        # sent straight to the processor, as a signal that skipped the client would be
        case.run(case.event(kind="approve", instance=case.instance(), actor="a" * 1_000, evidence="e" * 10_000))
    audit = case.state["instances"][case.instance()].get("operator", [])
    assert len(audit) <= 100
    assert all(len(entry["evidence"]) <= 500 and len(entry["actor"]) <= 64 for entry in audit)


def test_huge_names_and_many_bad_messages_leave_the_session_small_and_effects_visible():
    case = Case()
    case.input(order())
    huge = "k" * 100_000
    for name, value in ((huge, 1), ("input.order.details", {huge: 1.5})):
        case.run(case.event(kind="input", name=name, value=value))
    assert len(json.dumps(case.state)) < 20_000
    case.run(*[case.event(kind="approve", actor="ana", instance="nope") for _ in range(400)])
    issue = case.state["issues"]["issue.engine.ingest"]
    assert len(issue) == 101
    assert issue["more"] == [{"kind": "more_rejected", "count": 302}]
    unknown = [case.event(kind="outcome", op="reply", instance="ord-1.zz", status="completed", external_id=f"p{n}")
               for n in range(50)]  # fmt: skip
    case.run(*unknown)
    assert len(case.state["issues"]["issue.engine.ingest"]["ord-1.zz"]) == 20
    case.run(case.event(kind="resolve", actor="ana", instance="more"))
    assert "more" not in case.state["issues"]["issue.engine.ingest"]
