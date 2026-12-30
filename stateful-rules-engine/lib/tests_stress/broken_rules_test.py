"""Rules that fail for a while, or a catalog that lacks what a session holds."""

import pytest

from scenarios import DAY, delivered, deploy, ended, failing, rules, scenario
from stateful_rules.app.evaluation.ports import EvaluationError
from stateful_rules.app.evaluation.processor import Processor
from stateful_rules.app.facts.catalog import Catalog, Goal
from world import World, shop


def broken(_):
    msg = "typo in a rule"
    raise EvaluationError(msg)


@scenario
def test_evaluation_failure_is_retried_without_a_new_event():
    world = World(failing(3)).order(0).run(5000)
    assert len(world.standing("charge")) == 1
    return delivered(world)


@scenario
def test_events_during_two_days_of_broken_rules_are_kept_and_applied():
    world = World().order(0, amount=1).run(100)
    world.at(100, deploy(world, rules(broken))).order(200, amount=2).order(300, amount=3).run(DAY)
    assert len(world.standing("charge")) == 1
    assert "evaluation_failed" in world.issues["issue.engine.rules"]
    world.at(DAY, deploy(world, rules(shop))).run(DAY + 1000)  # retried without any event
    assert world.issues == {}
    world.input(DAY + 1000, "delivery", {}).run(2 * DAY)
    (charge,) = world.standing("charge")
    assert world.state["instances"][charge]["params"] == {"amount": 3}
    return ended(world, "completed", charges=1, reserves=1)


@scenario
def test_cancel_during_broken_rules_waits_but_running_refunds_go_on():
    world = World().plan("charge", "compensate", "accepted").order(0, amount=1).order(100, amount=2).run(120)
    world.at(120, deploy(world, rules(broken))).webhook(200, "charge", "applied", undo=True)
    world.order(300, "cancelled").run(1000)
    assert world.ops("charge") == ["request", "compensate"]  # no new payment while the rules are unknown
    return ended(world.at(1000, deploy(world, rules(shop))).run(), "cancelled")


def test_worker_without_a_task_type_leaves_the_session_untouched():
    world = World().order(0).run(100)
    state = world.state
    fewer = Catalog(list(world.catalog.facts.values()), [], [Goal("goal.app.cancelled")])
    with pytest.raises(
        EvaluationError, match=r"does not know the task types \['task.app.charge', 'task.app.reserve'\]"
    ):
        Processor(fewer, world.processor.engine).process(state, [{"kind": "check", "id": "c"}], 200)
    assert world.state == state
