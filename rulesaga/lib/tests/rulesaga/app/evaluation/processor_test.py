"""Named scenarios of the session logic."""

import shutil
import time

import pytest
from order_payment.models import MODELS as CATALOG

from rulesaga.adapters.connectors.rego.engine import RegoEngine, write_manifest
from rulesaga.app.evaluation.monitor import explain, facts_of, metrics, summary
from rulesaga.app.evaluation.ports import DEADLINE, Evaluation, EvaluationError
from rulesaga.app.evaluation.processor import Processor
from rulesaga.app.facts.catalog import Catalog
from support import ENGINE, RULES, Case, key, order


class BrokenEngine:
    depends_on: dict = {}  # noqa: RUF012

    def evaluate(self, facts):
        msg = "boom"
        raise EvaluationError(msg)


def paid_order(amount: int = 1000) -> Case:
    case = Case()
    case.input(order(amount))
    case.outcome("submit", "pending", external_id="p1")
    case.paid()
    return case


def test_order_walkthrough_matches_confirmed_example():
    case = Case()
    assert case.input(order()) == [("submit", "payment")]
    task = case.facts["task"]["payment"]["charge"]["value"]["items"]["o1"]
    assert task["status"] == "pending"
    assert case.commands[0]["key"] == key("ord-1", "e1")
    case.outcome("submit", "pending", external_id="p1")
    assert [p["op"] for p in case.polls] == ["poll"]
    case.paid()
    assert case.facts["task"]["payment"]["charge"]["value"]["items"]["o1"]["status"] == "done"
    assert case.facts["reply"]["payment"]["charge"]["value"]["items"]["o1"] == {"payment_id": "p1"}

    assert case.input(order(status="cancelled")) == [("compensate", "payment")]
    assert case.commands[-1]["key"] == key("ord-1", "e1") + ".undo"
    (entry,) = case.facts["lifecycle"]["payment"]["charge"]["value"]["items"].values()
    assert entry["status"] == "pending"
    case.outcome("compensate", "completed", external_id="r1")
    assert case.facts["lifecycle"] == {}


def test_pay_order_then_cancel_refunds_once():
    case = paid_order()
    case.input(order(status="cancelled"))
    case.input(order(status="cancelled"))
    case.outcome("compensate", "completed", external_id="r1")
    case.run(at=1000)
    assert [c["op"] for c in case.commands] == ["submit", "compensate"]
    assert case.state["completed"]


def test_completed_goal_keeps_payment_cancelled_goal_refunds_it():
    completed = paid_order()
    assert completed.input({"order_id": "o1"}, "input.order.delivery") == []
    assert completed.state["goal"] == "goal.order.completed"
    assert completed.facts["goal"]["order"]["completed"]["source"] == {
        "rules": ["order.complete_delivered_order"],
    }
    completed.run(at=1000)
    assert completed.state["completed"]

    cancelled = paid_order()
    assert cancelled.input(order(status="cancelled")) == [("compensate", "payment")]
    assert cancelled.state["goal"] == "goal.order.cancelled"


def test_deadline_expires_late_payment_is_refunded():
    case = Case()
    case.input(order())
    case.outcome("submit", "pending", external_id="p1")
    assert case.wake_at == 3601
    assert case.run(at=3601) == [("cancel", "payment")]
    assert case.state["goal"] == "goal.order.expired"
    assert case.paid() == [("compensate", "payment")]


def test_order_above_limit_waits_for_approval_and_amount_change_asks_again():
    case = Case()
    assert case.input(order(90_000)) == [("submit", "approval")]
    assert "payment" not in case.facts["task"]
    case.outcome("submit", "pending", "approval.review")
    # nothing to undo on a read-only task, so the replacement does not wait
    assert case.input(order(95_000)) == [("cancel", "approval"), ("submit", "approval")]


def test_approval_facts_match_confirmed_example():
    case = Case()
    case.input(order(90_000))
    case.outcome("submit", "pending", "approval.review")
    approval = case.facts["task"]["approval"]["review"]["value"]["items"]["o1"]
    assert approval["status"] == "pending"
    assert approval["id"].startswith("ord-1.e1.approval.review.o1.1-")
    assert "payment" not in case.facts["task"]
    case.input(order(95_000))
    case.outcome("cancel", "no_effect", "approval.review", 1)
    assert case.facts["task"]["approval"]["review"]["value"]["items"]["o1"]["id"].startswith(
        "ord-1.e1.approval.review.o1.2-"
    )
    assert case.facts["lifecycle"] == {}
    assert case.approve(gen=2) == [("submit", "payment")]
    assert case.facts["task"]["payment"]["charge"]["value"]["items"]["o1"]["params"] == {"amount_minor": 95_000}


def test_rejected_approval_leaves_nothing_charged():
    case = Case()
    case.input(order(90_000))
    case.outcome("submit", "pending", "approval.review")
    case.approve("rejected")
    case.run(at=1000)
    assert case.state["goal"] == "goal.order.rejected"
    assert case.state["completed"]
    assert {c["type"] for c in case.commands} == {"task.approval.review"}


def test_late_paid_reply_after_cancel_triggers_refund():
    case = Case()
    case.input(order())
    case.outcome("submit", "pending", external_id="p1")
    assert case.input(order(status="cancelled")) == [("cancel", "payment")]
    assert case.paid() == [("compensate", "payment")]
    assert not case.state["completed"]


def test_refused_refund_keeps_session_open_with_issue():
    case = paid_order()
    case.input(order(status="cancelled"))
    case.outcome("compensate", "refused")
    case.run(at=10_000)
    assert not case.state["completed"]
    assert "payment" in case.issues()
    assert any("issue.payment.charge" in reason for reason in case.stuck())
    case.run(case.event(kind="settle", instance=case.instance(), actor="ops", evidence="bank transfer"))
    case.run(at=20_000)
    assert case.state["completed"]
    assert case.state["instances"][case.instance()]["operator"][0]["actor"] == "ops"


def test_overdue_task_open_issue_and_dead_end_are_reported_as_stuck():
    overdue = Case()
    overdue.input(order(90_000))
    assert any("overdue task" in reason for reason in overdue.stuck(at=200_000))

    broken = Case()
    broken.input({"order_id": "o1"})
    assert any("issue.engine.ingest" in reason for reason in broken.stuck())

    nothing = Case()
    nothing.input({"order_id": "o1"}, "input.order.delivery")
    assert any("dead end" in reason for reason in nothing.stuck())
    report = metrics([summary(overdue.state, overdue.catalog, 200_000)])
    assert "sr_sessions_stuck 1" in report
    assert 'sr_pending_tasks{type="task.approval.review"} 1' in report


def test_failed_evaluation_holds_new_requests_but_continues_refunds():
    case = paid_order()
    case.input(order(status="cancelled"))
    case.processor.engine = BrokenEngine()
    case.input(order(90_000))
    assert case.state["sealed"]

    other = Case()
    other.input(order(90_000))
    other.outcome("submit", "pending", "approval.review")
    other.input(order(95_000))
    other.processor.engine = BrokenEngine()
    assert other.input(order(96_000)) == []
    assert other.state["eval_failed"]
    assert "evaluation_failed" in other.facts["issue"]["engine"]["rules"]["value"]["items"]
    assert other.outcome("cancel", "no_effect", "approval.review", 1) == []
    other.processor.engine = ENGINE
    assert ("submit", "approval") in other.input(order(96_000))


def test_refund_continues_while_evaluation_fails():
    case = Case()
    case.input(order())
    case.outcome("submit", "pending", external_id="p1")
    case.input(order(status="cancelled"))
    case.processor.engine = BrokenEngine()
    assert case.paid() == [("compensate", "payment")]


def test_webhook_before_submit_result_gives_same_state():
    early, late = Case(), Case()
    for case in (early, late):
        case.input(order())
    early.paid()
    early.outcome("submit", "pending", external_id="p1")
    late.outcome("submit", "pending", external_id="p1")
    late.paid()
    assert early.facts["task"] == late.facts["task"]
    assert early.facts["reply"] == late.facts["reply"]


def test_repeated_pending_answers_raise_no_issue():
    case = Case()
    case.input(order(90_000))
    case.outcome("submit", "pending", "approval.review")
    for _ in range(5):
        assert case.outcome("poll", "pending", "approval.review") == []
    assert case.issues() == {}
    assert len(case.state["instances"][case.instance("approval.review")]["evidence"]) == 2


def test_goal_seals_session_and_later_input_change_raises_issue():
    case = paid_order()
    case.input({"order_id": "o1"}, "input.order.delivery")
    assert case.input(order(5000)) == []
    assert "input_after_seal" in case.facts["issue"]["engine"]["rules"]["value"]["items"]
    case.run(case.event(kind="reopen", actor="ops"))
    assert "input_after_seal" not in case.state["issues"]["issue.engine.rules"]


def test_money_amounts_are_integers_in_minor_units():
    case = Case()
    assert case.input({"order_id": "o1", "amount_minor": 10.5, "status": "open"}) == []
    (issue,) = case.facts["issue"]["engine"]["ingest"]["value"]["items"].values()
    assert "float not allowed" in issue["events"][0]["detail"]


def test_replacement_waits_until_previous_instance_settles():
    case = paid_order()
    assert case.input(order(2000)) == [("compensate", "payment")]
    assert case.run() == []
    assert case.outcome("compensate", "completed", external_id="r1") == [("submit", "payment")]
    assert case.commands[-1]["key"].startswith("ord-1.e1.payment.charge.o1.2-")


def test_crash_after_provider_call_leads_to_status_query_not_resubmit():
    case = Case()
    case.input(order())
    assert case.outcome("submit", "unknown") == []
    assert [p["op"] for p in case.polls] == ["poll"]
    assert "payment" in case.issues()
    assert case.outcome("poll", "not_found", at=10) == []  # too early to trust
    assert case.outcome("poll", "not_found", at=500) == [("submit", "payment")]
    assert case.commands[-1]["key"] == case.commands[0]["key"]


def test_reused_order_id_never_reuses_an_idempotency_key():
    first, second = Case(), Case()
    second.count = 100
    first.input(order())
    second.input(order())
    assert first.commands[0]["key"] != second.commands[0]["key"]


def test_duplicate_webhook_is_ignored_and_second_charge_raises_issue():
    case = Case()
    case.input(order())
    event = case.event(
        kind="outcome",
        instance=case.instance(),
        op="reply",
        status="completed",
        external_id="p1",
        output={"payment_id": "p1"},
    )
    case.run(event)
    before = case.state["instances"]
    case.run(event)
    assert case.state["instances"] == before
    assert case.issues() == {}
    case.paid("p2")
    (issue,) = case.facts["issue"]["payment"]["charge"]["value"]["items"].values()
    assert issue["events"][0]["kind"] == "duplicate_reply"


def test_size_cap_holds_new_tasks_but_accepts_events():
    case = Case(max_state_bytes=10)
    assert case.input(order()) == []
    assert case.state["facts"]["input.order.details"]["version"] == 1
    assert "state_size" in case.facts["issue"]["engine"]["rules"]["value"]["items"]


def test_explain_tells_why_a_task_exists():
    case = paid_order()
    found = explain(case.state, case.catalog, case.instance())
    assert found["rule"] == "payment.charge_cleared_order"
    assert found["key_facts"] == {"derived.approval.payment_clearance.items.{item}.amount_minor": 1000}
    assert explain(case.state, case.catalog, "nope") == {}


def test_an_exception_of_a_call_is_an_issue_until_the_party_answers():
    case = Case()
    case.input(order())
    case.outcome("submit", "unknown", detail="ValueError: no rate for EUR", raised=True)
    issue = case.facts["issue"]["payment"]["charge"]["value"]["items"]
    (item,) = issue.values()
    assert {"kind": "call_failed", "detail": "ValueError: no rate for EUR"} in item["events"]
    case.outcome("poll", "not_found", at=case.now + 60)
    assert "call_failed" in str(case.facts["issue"]["payment"]["charge"])  # the party only says it never arrived
    case.outcome("submit", "pending", external_id="p1")
    assert "call_failed" not in str(case.facts["issue"])


class TwoGoals:
    """Rules under which an order is at once completed and cancelled, whatever happens."""

    depends_on: dict = {}  # noqa: RUF012

    def evaluate(self, facts):
        completed = {"name": "goal.order.completed", "value": {"free_postage": False}, "rule": "r.complete"}
        return Evaluation([completed, {"name": "goal.order.cancelled", "rule": "r.cancel"}], [])


def test_of_two_goals_at_once_the_lowest_priority_number_wins():
    case = Case(engine=TwoGoals())
    case.input(order())
    assert case.state["goal"] == "goal.order.cancelled"
    assert list(case.facts["goal"]["order"]) == ["cancelled"]
    value = case.facts["goal"]["order"]["cancelled"]["value"]
    assert value == {"priority": 10, "overrode": ["goal.order.completed"]}
    assert "issue" not in str(case.stuck())


def test_facts_of_a_sealed_session_say_which_goal_they_are_from():
    case = Case()
    case.input(order())
    case.outcome("submit", "pending", external_id="p1")
    facts = facts_of(case.state, case.processor.catalog)
    assert "as_of" not in facts["derived"]["payment"]["result"]["source"]
    assert "source" not in facts["timer"]["order"]["payment_deadline"]["value"]["items"]["o1"]
    case.run(at=3601)
    case.paid()
    facts = facts_of(case.state, case.processor.catalog)
    assert facts["derived"]["payment"]["result"]["value"]["items"]["o1"] == {"status": "pending"}
    assert facts["derived"]["payment"]["result"]["source"]["as_of"] == "goal.order.expired"
    assert facts["timer"]["order"]["payment_deadline"]["value"]["items"]["o1"]["source"]["as_of"]
    assert "as_of" not in facts["goal"]["order"]["expired"]["source"]


def test_the_engine_refuses_to_start_on_an_outdated_build(tmp_path):
    rules = tmp_path / "rules"
    shutil.copytree(RULES, rules)
    manifest = rules / "manifest.json"
    built = manifest.read_text()
    fewer = Catalog([], [], [])
    with pytest.raises(EvaluationError, match="changed since the last build"):
        Processor(fewer, RegoEngine(rules))
    write_manifest(rules)  # without what a build records
    with pytest.raises(EvaluationError, match="incomplete"):
        RegoEngine(rules)
    manifest.unlink()
    with pytest.raises(EvaluationError, match=r"no manifest\.json"):
        RegoEngine(rules)
    manifest.write_text(built)
    (rules / "order" / "rules" / "extra.rego").write_text("package rules.order.extra\n")
    with pytest.raises(EvaluationError, match="changed since the last build"):
        Processor(CATALOG, RegoEngine(rules))


def test_a_pass_out_of_time_says_so_and_keeps_its_inputs():
    case = Case()
    token = DEADLINE.set(time.monotonic() - 1)
    try:
        assert case.input(order()) == []
    finally:
        DEADLINE.reset(token)
    (issue,) = case.state["issues"]["issue.engine.rules"]["evaluation_failed"]
    assert issue["detail"].startswith("the pass ran out of time")
    assert case.facts["input"]["order"]["details"]
