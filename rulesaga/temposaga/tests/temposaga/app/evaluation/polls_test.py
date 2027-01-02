"""How often a session asks a party what happened."""

import dataclasses
from itertools import pairwise

import pytest

from regosaga import InvalidFactError
from support import CATALOG, Case, order
from temposaga import compat
from temposaga.app.evaluation.loop import SessionLoop
from temposaga.app.facts.catalog import Catalog

PENDING = {"status": "pending"}


def waiting(case: Case | None = None, amount: int = 1000) -> tuple[Case, SessionLoop, int]:
    """A request that the party confirmed once; returns the case, its loop and the time."""
    case = case or Case()
    loop = SessionLoop({})
    opened = case.event(kind="input", name="input.order.details", value=order(amount))
    (request,) = loop.absorb(case.processor.process(case.state, [opened], 0), 0)
    loop.finish(request, PENDING, 0)
    step(case, loop, 1)
    return case, loop, 1


def step(case: Case, loop: SessionLoop, now: int) -> None:
    result = case.processor.process(loop.state or case.state, loop.take(), now, busy=set(loop.running))
    case.state = result["state"]
    loop.absorb(result, now)


def ask(case: Case, loop: SessionLoop, answer: dict = PENDING) -> int:
    """Run the next status query when it is due; returns the time."""
    now = min(poll["due"] for poll in loop.polls.values())
    (query,) = loop.start_polls(now)
    loop.finish(query, answer, now)
    if loop.inbox:
        step(case, loop, now)
    return now


def intervals(case: Case, loop: SessionLoop, count: int) -> list[int]:
    times = [ask(case, loop) for _ in range(count + 1)]
    return [later - earlier for earlier, later in pairwise(times)]


def with_payment(**changes) -> Case:
    charge = dataclasses.replace(CATALOG.tasks["task.payment.charge"], **changes)
    tasks = [charge, CATALOG.tasks["task.approval.review"]]
    return Case(catalog=Catalog(list(CATALOG.facts.values()), tasks, list(CATALOG.goals.values()), CATALOG.data_models))


def test_unanswered_polls_double_up_to_the_cap_and_reset_on_new_evidence():
    case, loop, _ = waiting()
    # the first status answer is news; from then on nothing changes
    assert intervals(case, loop, 6) == [60, 120, 240, 480, 600, 600]

    now = ask(case, loop, {"status": "pending", "external_id": "pay-1"})

    assert [p["due"] - now for p in loop.polls.values()] == [60]


def test_poll_backoff_of_one_keeps_a_fixed_interval():
    case, loop, _ = waiting(with_payment(poll_backoff=1))

    assert intervals(case, loop, 4) == [60, 60, 60, 60]


@pytest.mark.parametrize("action", ["retry", "resume"])
def test_operator_action_polls_at_once_and_fast_again(action):
    case, loop, _ = waiting()
    intervals(case, loop, 5)
    now = max(0, *(p["due"] for p in loop.polls.values())) - 500

    loop.receive(case.event(kind=action, actor="ana"))
    step(case, loop, now)

    assert [(p["due"] - now, p["every"]) for p in loop.polls.values()] == [(1, 60)]


def test_approval_with_a_lost_webhook_is_found_before_the_order_deadline():
    case, loop, now = waiting(amount=90_000)
    approved = {"status": "completed", "external_id": "a1", "output": {"decision": "approved", "approver": "boss"}}

    while now < 31 * 60:  # pending until minute 31, and the webhook that would say otherwise is lost
        now = ask(case, loop)
    found = ask(case, loop, approved)

    assert found < 3600
    assert case.state["goal"] is None


@pytest.mark.parametrize("changes", [{"poll_backoff": 0.5}, {"poll_max": 30}])
def test_poll_settings_that_would_speed_up_polling_are_refused(changes):
    with pytest.raises(InvalidFactError):
        with_payment(**changes)


def test_poll_settings_keep_the_build():
    task = 'TaskType("task.payment.charge", mode="async"%s)\n'
    charge = CATALOG.tasks["task.payment.charge"]

    plain = compat.counted_source((task % "").encode())
    assert compat.counted_source((task % ", poll_backoff=1, poll_max=600").encode()) == plain
    changed = dataclasses.replace(charge, poll_backoff=1, poll_max=600)
    assert Catalog([], [changed], []).digest() == Catalog([], [charge], []).digest()
