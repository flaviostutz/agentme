"""Which operations a task has, by mode and effect, and what the engine does with each."""

import pytest

from stateful_rules.app.evaluation.ports import Evaluation
from stateful_rules.app.facts.catalog import Catalog, FactType, Goal, Operation, Retry, TaskType
from stateful_rules.app.facts.naming import InvalidFactError
from stateful_rules.app.saga.step import Step, next_step
from support import Case


class Wanted:
    """One task, wanted as long as the order is open."""

    version, digest = 1, "a"
    depends_on: dict = {}  # noqa: RUF012

    def evaluate(self, facts):
        status = facts["input"]["app"]["order"]["value"]["status"]
        return Evaluation([], [] if status != "open" else [{"name": "task.app.ask", "item": "o1", "rule": "r"}])


def case_of(**task) -> Case:
    declared = TaskType("task.app.ask", **task)
    catalog = Catalog([FactType("input.app.order")], [declared], [Goal("goal.app.done", priority=1)])
    case = Case(Wanted(), catalog=catalog)
    case.input({"status": "open"}, "input.app.order")
    return case


def step_of_case(case: Case) -> Step:
    instance = case.state["instances"][case.instance("app.ask")]
    return next_step(instance, case.catalog.tasks["task.app.ask"])


@pytest.mark.parametrize(
    ("mode", "effect", "supports"),
    [
        ("sync", "read_only", (False, False, False)),
        ("async", "read_only", (True, True, False)),
        ("sync", "mutating", (True, False, True)),
        ("async", "mutating", (True, True, True)),
        ("sync", "irreversible", (True, False, False)),
        ("async", "irreversible", (True, True, False)),
    ],
)
def test_every_mode_and_effect_pair_has_the_operations_of_the_table(mode, effect, supports):
    task = TaskType("task.app.ask", mode=mode, effect=effect)
    assert (task.supports_status, task.supports_cancel, task.supports_compensate) == supports


@pytest.mark.parametrize(
    "wrong",
    [
        {},
        {"mode": "later"},
        {"mode": "sync", "supports_cancel": True},
        {"mode": "async", "supports_status": False},
        {"mode": "async", "operations": {"request": Operation()}},
        {"mode": "async", "operations": {"invoke": Operation(retry=Retry(maximum_attempts=2))}},
    ],
)
def test_a_wrong_declaration_is_refused(wrong):
    with pytest.raises(InvalidFactError):
        TaskType("task.app.ask", **wrong)


def test_zero_attempts_which_temporal_takes_as_forever_is_refused():
    with pytest.raises(InvalidFactError):
        Retry(maximum_attempts=0)


def test_a_party_that_prevents_duplicates_may_be_retried():
    task = TaskType(
        "task.app.ask", mode="async", idempotent=True, operations={"invoke": Operation(retry=Retry(maximum_attempts=3))}
    )
    assert task.activity_settings("invoke")["attempts"] == 3


def test_only_calls_that_change_nothing_are_retried_by_default():
    query = TaskType("task.app.ask", mode="sync", effect="read_only")
    charge = TaskType("task.app.ask", mode="sync")
    assert [query.retry("invoke").maximum_attempts, charge.retry("invoke").maximum_attempts] == [3, 1]
    assert [charge.retry(op).maximum_attempts for op in ("status", "status_undo", "compensate")] == [3, 3, 1]


def test_a_failed_query_is_invoked_again_with_backoff_and_then_waits_for_an_operator():
    case = case_of(mode="sync", effect="read_only", resend_after=10, resend_backoff=2, max_sends=3)
    key = case.commands[0]["key"]
    for wait in (10, 20):
        case.outcome("invoke", "unknown", "app.ask", raised=True)
        assert case.run(at=case.now) == []
        assert case.run(at=case.now + wait) == [("invoke", "app")]
    case.outcome("invoke", "unknown", "app.ask", raised=True)
    assert step_of_case(case) is Step.WAIT_APPROVAL
    assert case.polls == []
    assert {c["key"] for c in case.commands} == {key}
    assert case.run(case.event(kind="approve", actor="ana", instance=case.instance("app.ask"))) == [("invoke", "app")]


def test_a_call_no_worker_took_is_invoked_again_without_asking_for_its_status():
    case = case_of(mode="async", resend_after=5)
    case.outcome("invoke", "not_sent", "app.ask")
    assert case.polls == []
    assert case.issues()
    assert case.run(at=case.now + 5) == [("invoke", "app")]


def test_a_withdrawn_task_whose_call_no_worker_took_is_settled_at_once():
    case = case_of(mode="async")
    case.outcome("invoke", "not_sent", "app.ask")
    assert case.input({"status": "cancelled"}, "input.app.order") == []
    assert step_of_case(case) is Step.SETTLED


def test_a_sync_task_that_is_only_accepted_is_an_issue():
    case = case_of(mode="sync")
    case.outcome("invoke", "accepted", "app.ask", ref="r1")
    events = case.state["instances"][case.instance("app.ask")]["anomalies"]
    assert [a["kind"] for a in events] == ["sync_accepted"]


def test_a_command_carries_the_settings_of_its_activity():
    case = case_of(mode="async", task_queue="slow", operations={"invoke": Operation(start_to_close=30)})
    settings = case.commands[0]["settings"]
    assert (settings["queue"], settings["start_to_close"], settings["schedule_to_start"]) == ("slow", 30, 300)


def test_a_sync_query_is_invoked_once_and_its_answer_becomes_the_reply_fact():
    case = case_of(mode="sync", effect="read_only")
    case.outcome("invoke", "applied", "app.ask", ref="r1", data={"tier": "gold"})
    assert [c["op"] for c in case.commands] == ["invoke"]
    assert case.polls == []
    reply = case.facts["reply"]["app"]["ask"]["value"]["items"]["o1"]
    assert "gold" in str(reply)
