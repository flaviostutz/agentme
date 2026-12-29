"""Named scenarios of the session logic."""

import shutil

import pytest
from order_payment.models import MODELS as CATALOG
from order_payment.order.facts import Order

from stateful_rules.adapters.rego.engine import RegoEngine, write_manifest
from stateful_rules.app.evaluation.monitor import explain, metrics, summary
from stateful_rules.app.evaluation.ports import Evaluation, EvaluationError
from stateful_rules.app.facts.catalog import Catalog, FactType
from support import ENGINE, RULES, Case, key, order


class BrokenEngine:
    version = ENGINE.version
    digest = ENGINE.digest

    def evaluate(self, facts):
        msg = "boom"
        raise EvaluationError(msg)


def paid_order(amount: int = 1000) -> Case:
    case = Case()
    case.input(order(amount))
    case.outcome("request", "accepted", ref="p1")
    case.paid()
    return case


def test_order_walkthrough_matches_confirmed_example():
    case = Case()
    assert case.input(order()) == [("request", "payment")]
    task = case.facts["task"]["payment"]["value"]["items"]["o1"]
    assert task["status"] == "pending"
    assert case.commands[0]["key"] == key("ord-1", "e1")
    case.outcome("request", "accepted", ref="p1")
    assert [p["op"] for p in case.polls] == ["status"]
    case.paid()
    assert case.facts["task"]["payment"]["value"]["items"]["o1"]["status"] == "done"
    assert case.facts["reply"]["payment"]["value"]["items"]["o1"] == {"payment_id": "p1"}

    assert case.input(order(status="cancelled")) == [("compensate", "payment")]
    assert case.commands[-1]["key"] == key("ord-1", "e1") + ".undo"
    (entry,) = case.facts["lifecycle"]["payment"]["value"]["items"].values()
    assert entry["status"] == "pending"
    case.outcome("compensate", "applied", ref="r1")
    assert case.facts["lifecycle"] == {}


def test_pay_order_then_cancel_refunds_once():
    case = paid_order()
    case.input(order(status="cancelled"))
    case.input(order(status="cancelled"))
    case.outcome("compensate", "applied", ref="r1")
    case.run(at=1000)
    assert [c["op"] for c in case.commands] == ["request", "compensate"]
    assert case.state["completed"]


def test_completed_goal_keeps_payment_cancelled_goal_refunds_it():
    completed = paid_order()
    assert completed.input({"order_id": "o1"}, "input.delivery") == []
    assert completed.state["goal"] == "goal.order_completed"
    assert completed.facts["goal"]["order_completed"]["source"] == {
        "rules": ["order.complete_delivered_order"],
        "rules_version": ENGINE.version,
    }
    completed.run(at=1000)
    assert completed.state["completed"]

    cancelled = paid_order()
    assert cancelled.input(order(status="cancelled")) == [("compensate", "payment")]
    assert cancelled.state["goal"] == "goal.order_cancelled"


def test_deadline_expires_late_payment_is_refunded():
    case = Case()
    case.input(order())
    case.outcome("request", "accepted", ref="p1")
    assert case.wake_at == 3601
    assert case.run(at=3601) == [("cancel", "payment")]
    assert case.state["goal"] == "goal.order_expired"
    assert case.paid() == [("compensate", "payment")]


def test_order_above_limit_waits_for_approval_and_amount_change_asks_again():
    case = Case()
    assert case.input(order(90_000)) == [("request", "approval")]
    assert "payment" not in case.facts["task"]
    case.outcome("request", "accepted", "approval")
    # nothing to undo on a read-only task, so the replacement does not wait
    assert case.input(order(95_000)) == [("cancel", "approval"), ("request", "approval")]


def test_approval_facts_match_confirmed_example():
    case = Case()
    case.input(order(90_000))
    case.outcome("request", "accepted", "approval")
    approval = case.facts["task"]["approval"]["value"]["items"]["o1"]
    assert approval["status"] == "pending"
    assert approval["id"].startswith("ord-1.e1.approval.o1.1-")
    assert "payment" not in case.facts["task"]
    case.input(order(95_000))
    case.outcome("cancel", "not_applied", "approval", 1)
    assert case.facts["task"]["approval"]["value"]["items"]["o1"]["id"].startswith("ord-1.e1.approval.o1.2-")
    assert case.facts["lifecycle"] == {}
    assert case.approve(gen=2) == [("request", "payment")]
    assert case.facts["task"]["payment"]["value"]["items"]["o1"]["params"] == {"amount_minor": 95_000}


def test_rejected_approval_leaves_nothing_charged():
    case = Case()
    case.input(order(90_000))
    case.outcome("request", "accepted", "approval")
    case.approve("rejected")
    case.run(at=1000)
    assert case.state["goal"] == "goal.order_rejected"
    assert case.state["completed"]
    assert {c["type"] for c in case.commands} == {"task.approval"}


def test_late_paid_reply_after_cancel_triggers_refund():
    case = Case()
    case.input(order())
    case.outcome("request", "accepted", ref="p1")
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
    assert any("issue.payment" in reason for reason in case.stuck())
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
    assert any("issue.ingest" in reason for reason in broken.stuck())

    nothing = Case()
    nothing.input({"order_id": "o1"}, "input.delivery")
    assert any("dead end" in reason for reason in nothing.stuck())
    report = metrics([summary(overdue.state, overdue.catalog, 200_000)])
    assert "sr_sessions_stuck 1" in report
    assert 'sr_pending_tasks{type="task.approval"} 1' in report


def test_failed_evaluation_holds_new_requests_but_continues_refunds():
    case = paid_order()
    case.input(order(status="cancelled"))
    case.processor.engine = BrokenEngine()
    case.input(order(90_000))
    assert case.state["sealed"]

    other = Case()
    other.input(order(90_000))
    other.outcome("request", "accepted", "approval")
    other.input(order(95_000))
    other.processor.engine = BrokenEngine()
    assert other.input(order(96_000)) == []
    assert other.state["eval_failed"]
    assert "evaluation_failed" in other.facts["issue"]["engine"]["value"]["items"]
    assert other.outcome("cancel", "not_applied", "approval", 1) == []
    other.processor.engine = ENGINE
    assert ("request", "approval") in other.input(order(96_000))


def test_refund_continues_while_evaluation_fails():
    case = Case()
    case.input(order())
    case.outcome("request", "accepted", ref="p1")
    case.input(order(status="cancelled"))
    case.processor.engine = BrokenEngine()
    assert case.paid() == [("compensate", "payment")]


def test_webhook_before_submit_result_gives_same_state():
    early, late = Case(), Case()
    for case in (early, late):
        case.input(order())
    early.paid()
    early.outcome("request", "accepted", ref="p1")
    late.outcome("request", "accepted", ref="p1")
    late.paid()
    assert early.facts["task"] == late.facts["task"]
    assert early.facts["reply"] == late.facts["reply"]


def test_repeated_pending_answers_raise_no_issue():
    case = Case()
    case.input(order(90_000))
    case.outcome("request", "accepted", "approval")
    for _ in range(5):
        assert case.outcome("status", "accepted", "approval") == []
    assert case.issues() == {}
    assert len(case.state["instances"][case.instance("approval")]["evidence"]) == 2


def test_goal_seals_session_and_later_input_change_raises_issue():
    case = paid_order()
    case.input({"order_id": "o1"}, "input.delivery")
    assert case.input(order(5000)) == []
    assert "input_after_seal" in case.facts["issue"]["engine"]["value"]["items"]
    case.run(case.event(kind="reopen", actor="ops"))
    assert "input_after_seal" not in case.state["issues"]["issue.engine"]


def test_money_amounts_are_integers_in_minor_units():
    case = Case()
    assert case.input({"order_id": "o1", "amount_minor": 10.5, "status": "open"}) == []
    (issue,) = case.facts["issue"]["ingest"]["value"]["items"].values()
    assert "float not allowed" in issue["events"][0]["detail"]


def test_replacement_waits_until_previous_instance_settles():
    case = paid_order()
    assert case.input(order(2000)) == [("compensate", "payment")]
    assert case.run() == []
    assert case.outcome("compensate", "applied", ref="r1") == [("request", "payment")]
    assert case.commands[-1]["key"].startswith("ord-1.e1.payment.o1.2-")


def test_new_rules_never_downgrade_a_session(tmp_path):
    rules = tmp_path / "rules"
    shutil.copytree(RULES, rules)
    write_manifest(rules, ENGINE.version + 1)
    case = Case(RegoEngine(rules))
    case.input(order())
    case.processor.engine = ENGINE
    assert case.input(order(2000)) == []
    assert case.state["rules"]["version"] == ENGINE.version + 1


def test_rule_change_drops_requirement_and_unwinds_task_on_next_event(tmp_path):
    rules = tmp_path / "rules"
    shutil.copytree(RULES, rules)
    payment = rules / "payment" / "rules" / "collection.rego"
    payment.write_text(
        payment.read_text().replace(
            '"rule": "payment.charge_cleared_order",\n} if {',
            '"rule": "payment.charge_cleared_order",\n} if {\n\tfalse',
        )
    )
    write_manifest(rules, ENGINE.version + 1)

    case = paid_order()
    case.processor.engine = RegoEngine(rules)
    assert case.input(order()) == [("compensate", "payment")]
    assert case.state["rules"]["version"] == ENGINE.version + 1


def test_crash_after_provider_call_leads_to_status_query_not_resubmit():
    case = Case()
    case.input(order())
    assert case.outcome("request", "unknown") == []
    assert [p["op"] for p in case.polls] == ["status"]
    assert "payment" in case.issues()
    assert case.outcome("status", "not_found", at=10) == []  # too early to trust
    assert case.outcome("status", "not_found", at=500) == [("request", "payment")]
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
        kind="outcome", instance=case.instance(), op="reply", outcome="applied", ref="p1", data={"payment_id": "p1"}
    )
    case.run(event)
    before = case.state["instances"]
    case.run(event)
    assert case.state["instances"] == before
    assert case.issues() == {}
    case.paid("p2")
    (issue,) = case.facts["issue"]["payment"]["value"]["items"].values()
    assert issue["events"][0]["kind"] == "duplicate_reply"


def test_size_cap_holds_new_tasks_but_accepts_events():
    case = Case(max_state_bytes=10)
    assert case.input(order()) == []
    assert case.state["facts"]["input.order"]["version"] == 1
    assert "state_size" in case.facts["issue"]["engine"]["value"]["items"]


def test_explain_tells_why_a_task_exists():
    case = paid_order()
    found = explain(case.state, case.catalog, case.instance())
    assert found["rule"] == "payment.charge_cleared_order"
    assert found["key_facts"] == {"derived.payment_clearance.items.{item}.amount_minor": 1000}
    assert explain(case.state, case.catalog, "nope") == {}


class OrderV2(Order):
    currency: str


def schema_2(migrations):
    facts = [
        FactType("input.order", OrderV2) if name == "input.order" else fact for name, fact in CATALOG.facts.items()
    ]
    parts = (facts, list(CATALOG.tasks.values()), list(CATALOG.goals.values()))
    return Catalog(*parts, schema_version=2, migrations=migrations)


CURRENCY = {1: {"input.order": lambda value: {**value, "currency": "EUR"}}}


def test_stored_data_is_migrated_before_evaluation_without_redoing_tasks():
    case = paid_order()
    assert case.facts["session"]["schema"]["value"] == {"version": 1}
    case.processor.catalog = schema_2(CURRENCY)
    assert case.run() == []
    assert case.state["facts"]["input.order"]["value"]["currency"] == "EUR"
    assert case.state["schema"] == 2
    assert case.state["instances"][case.instance()]["retired"] is False


@pytest.mark.parametrize(
    ("migrations", "why"),
    [
        ({}, "no migration from schema 1"),
        ({1: {}}, "input.order: schema mismatch"),
        ({1: {"input.order": lambda value: value["nope"]}}, "a migration failed: KeyError"),
    ],
)
def test_events_wait_while_the_data_cannot_be_migrated(migrations, why):
    case = paid_order()
    case.processor.catalog = schema_2(migrations)
    changed = {**order(), "status": "cancelled", "currency": "EUR"}
    assert case.input(changed) == []
    issue = case.facts["issue"]["engine"]["value"]["items"]["migration_failed"]["events"][0]
    assert why in issue["detail"]
    assert (issue["held"], case.state["schema"]) == (1, 1)
    assert case.state["facts"]["input.order"]["value"]["status"] == "open"  # nothing was applied
    case.processor.catalog = schema_2(CURRENCY)
    assert case.run() == [("compensate", "payment")]  # the held cancellation is applied now
    assert case.state["held"] == []
    assert "migration_failed" not in str(case.facts["issue"])


def test_an_older_worker_holds_events_of_a_newer_session():
    case = paid_order()
    case.processor.catalog = schema_2(CURRENCY)
    case.run()
    case.processor.catalog = CATALOG
    assert case.input({**order(), "status": "cancelled"}) == []
    assert "newer than" in str(case.facts["issue"]["engine"])
    assert len(case.state["held"]) == 1


def test_an_exception_of_a_call_is_an_issue_until_the_party_answers():
    case = Case()
    case.input(order())
    case.outcome("request", "unknown", detail="ValueError: no rate for EUR", raised=True)
    issue = case.facts["issue"]["payment"]["value"]["items"]
    (item,) = issue.values()
    assert {"kind": "call_failed", "detail": "ValueError: no rate for EUR"} in item["events"]
    case.outcome("status", "not_found", at=case.now + 60)
    assert "call_failed" in str(case.facts["issue"]["payment"])  # the party only says it never arrived
    case.outcome("request", "accepted", ref="p1")
    assert "call_failed" not in str(case.facts["issue"])


class TwoGoals:
    """Rules under which an order is at once completed and cancelled, whatever happens."""

    version, digest = ENGINE.version, ENGINE.digest

    def evaluate(self, facts):
        completed = {"name": "goal.order_completed", "value": {"free_postage": False}, "rule": "r.complete"}
        return Evaluation([completed, {"name": "goal.order_cancelled", "rule": "r.cancel"}], [])


def test_of_two_goals_at_once_the_lowest_priority_number_wins():
    case = Case(engine=TwoGoals())
    case.input(order())
    assert case.state["goal"] == "goal.order_cancelled"
    assert list(case.facts["goal"]) == ["order_cancelled"]
    value = case.facts["goal"]["order_cancelled"]["value"]
    assert value == {"priority": 10, "overrode": ["goal.order_completed"]}
    assert "issue" not in str(case.stuck())


def test_the_aspects_of_a_reached_goal_are_migrated():
    case = paid_order(30_000)
    case.input({"order_id": "o1"}, "input.delivery")
    assert case.facts["goal"]["order_completed"]["value"] == {"free_postage": True, "priority": 30}
    case.processor.catalog = schema_2(
        {1: {**CURRENCY[1], "goal.order_completed": lambda value: {"free_postage": False}}}
    )
    case.run()
    assert case.facts["goal"]["order_completed"]["value"] == {"free_postage": False, "priority": 30}
