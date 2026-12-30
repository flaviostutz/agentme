"""Dead ends: rules and tasks that wait for each other, never finish or need a person."""

import pytest
from pydantic import BaseModel, field_validator

from scenarios import DAY, delivered, deploy, ended, patient, reported, rules, scenario
from stateful_rules.app.facts.catalog import Catalog, FactType
from stateful_rules.app.facts.naming import InvalidFactError
from world import Rules, World, items, shop, shop_catalog


@scenario
def test_refused_payment_is_asked_again_when_an_operator_resolves_it():
    return delivered(World().plan("charge", "request", "refused").order(0).operator(100, "resolve", "charge"))


@scenario
def test_refused_refund_waits_for_an_operator():
    world = World().plan("charge", "compensate", "refused").order(0).order(100, "cancelled").run(DAY)
    assert not world.state["completed"]
    assert world.standing("reserve")  # stock is held until the money is sorted out
    world.operator(DAY, "settle", "charge").run(2 * DAY)
    return ended(world, "cancelled", charges=1)


@scenario
def test_refund_with_approval_waits_and_a_double_click_is_harmless():
    world = World(catalog=shop_catalog(charge={"compensation": "approval"})).order(0).order(100, "cancelled").run(1000)
    assert "compensate" not in world.ops("charge")
    world.operator(2000, "approve", "charge").operator(2001, "approve", "charge").run()
    return ended(world, "cancelled")


@scenario
def test_settled_payment_is_kept_and_reported():
    world = World().plan("charge", "request", "accepted").order(0).webhook(10, "charge", "applied", final=True)
    world.order(100, "cancelled").run(1000)
    assert "compensate" not in world.ops("charge")
    return ended(world.operator(1000, "resolve", "charge").run(), "cancelled", charges=1)


@scenario
def test_commit_reported_after_the_payment_is_not_forgotten():
    world = World().order(0).webhook(10, "charge", "applied", final=True).order(100, "cancelled").run(1000)
    assert "compensate" not in world.ops("charge")
    return world


@scenario
def test_resolving_a_live_anomaly_does_not_hide_a_later_problem():
    world = World().order(0).webhook(10, "charge", "applied", ref="other").operator(20, "resolve", "charge")
    world.webhook(30, "charge", "applied", final=True).order(100, "cancelled").run(1000)
    assert "issue.app.charge" in world.issues
    return world


@scenario
def test_second_shipment_needs_approval():
    world = World().order(0).input(10, "ship", {"to": "a"}).input(100, "ship", {"to": "b"}).run(1000)
    assert world.ops("ship") == ["request"]
    world.operator(1000, "approve", "ship", gen=2).run(2000)
    assert world.ops("ship") == ["request", "request"]
    return delivered(world)


@scenario
def test_failed_task_kept_by_the_goal_does_not_block_forever():
    world = World().plan("ship", "request", "refused").order(0).input(10, "ship", {"to": "a"})
    world.input(100, "delivery", {}).run(1000)
    assert not world.state["completed"]
    return ended(world.operator(1000, "resolve", "ship").run(), "completed", charges=1, reserves=1)


@scenario
def test_silent_task_kept_by_the_goal_can_be_settled():
    world = World().plan("ship", "request", "accepted").order(0).input(10, "ship", {"to": "a"})
    world.input(100, "delivery", {}).operator(1000, "settle", "ship").run()
    return ended(world, "completed", charges=1, reserves=1)


@scenario
def test_input_after_the_end_is_reported_and_can_be_dismissed():
    world = World().order(0).input(10, "delivery", {}).order(20, amount=999).run(1000)
    assert not world.state["completed"]
    return ended(world.operator(1000, "resolve", key="input_after_seal").run(), "completed", charges=1, reserves=1)


@scenario
def test_cancelled_order_can_be_reopened():
    world = World().order(0).order(100, "cancelled").order(110, amount=70).operator(120, "reopen")
    return delivered(world)


@scenario
def test_two_goals_at_once_end_in_the_one_with_the_lowest_priority():
    def rules(facts):
        emits, tasks = shop(facts)
        if facts["input"].get("order", {}).get("details", {}).get("value", {}).get("amount") == 13:
            emits += [{"name": "goal.app.cancelled"}, {"name": "goal.app.expired"}]
        return emits, tasks

    world = World(Rules(rules)).order(0, amount=13).run(1000)
    assert (world.state["sealed"], world.state["goal"]) == (True, "goal.app.cancelled")
    assert world.state["outputs"]["goal.app.cancelled"]["value"]["overrode"] == ["goal.app.expired"]
    return world


@scenario
def test_malformed_rule_output_is_an_issue_not_a_crash():
    bad = [
        {"name": "timer.app.deadline"},
        {"name": "timer.app.deadline", "value": {"seconds": "x", "start_key": 1}},
        {"name": "derived.app.note", "item": {"a": 1}, "value": 1},
    ]
    for emit in bad:
        world = World(Rules(lambda facts, emit=emit: ([emit], []))).order(0).run(100)
        assert "evaluation_failed" in world.issues["issue.engine.rules"]
    world = World(Rules(lambda facts: ([], [{"name": "task.app.charge"}]))).order(0).run(100)
    assert "evaluation_failed" in world.issues["issue.engine.rules"]
    return world


@scenario
def test_two_rules_disagreeing_on_a_timer_fail_the_evaluation():
    timers = [{"name": "timer.app.deadline", "value": {"seconds": s, "start_key": "o"}} for s in (10, 20)]
    world = World(Rules(lambda facts: (timers, []))).order(0).run(100)
    assert "evaluation_failed" in world.issues["issue.engine.rules"]
    return world


@scenario
def test_poison_input_becomes_an_issue():
    class Picky(BaseModel):
        to: str

        @field_validator("to")
        @classmethod
        def check(cls, value: str) -> str:
            return value[99]

    base = shop_catalog()
    facts = [f for f in base.facts.values() if f.name != "input.app.ship"]
    catalog = Catalog([*facts, FactType("input.app.ship", Picky)], list(base.tasks.values()), list(base.goals.values()))
    world = World(catalog=catalog).order(0).input(10, "ship", {"to": "a"}).at(20, {"kind": "outcome"}).run(1000)
    assert len(world.issues["issue.engine.ingest"]) == 2
    assert len(world.standing("charge")) == 1
    return world


@scenario
def test_wrong_task_settings_are_refused_at_startup():
    for change in (
        {"charge": {"poll_every": 0}},
        {"charge": {"on_change": "typo"}},
    ):
        with pytest.raises(InvalidFactError):
            shop_catalog(**change)
    return delivered(World().order(0))


def shop_with(change):
    """The shop with a change to what its rules return."""

    def function(facts):
        emits, tasks = shop(facts)
        return change(facts, emits, tasks)

    return rules(function)


@scenario
def test_rule_that_wants_a_payment_while_there_is_none_does_not_charge_forever():
    # paid -> not wanted -> refunded -> not paid -> wanted ...: lint refuses this rule, an engine must survive it
    def change(facts, emits, tasks):
        paid = items(facts, "reply.app.charge")
        return emits, [t for t in tasks if t["name"] != "task.app.charge" or not paid]

    world = World(shop_with(change)).order(0).run(9000)
    assert len(world.effects) - 1 == 10  # one is the reservation
    held = world.instance("charge", 11)["id"]
    assert world.issues["issue.app.charge"][f"task.app.charge:{held}"]["events"] == [{"kind": "keeps_coming_back"}]
    assert world.stuck
    assert world.standing("charge") == []
    world.at(9000, {"kind": "check"}).run(9500)
    assert world.ops("charge").count("request") == 10
    world.operator(9500, "approve", "charge", gen=11).run(9700)  # a person may insist
    assert world.ops("charge").count("request") > 10
    return ended(world.order(9700, "cancelled").run(), "cancelled")


@scenario
def test_many_corrections_in_one_day_are_not_a_loop():
    world = World()
    for n in range(40):
        world.order(n * 300, amount=n)
    return delivered(world, at=20_000)


@scenario
def test_two_tasks_that_wait_for_each_other_are_reported():
    def deadlock(facts):
        tasks = [{"name": "task.app.charge", "item": "o"}] if items(facts, "reply.app.reserve") else []
        return [], tasks + ([{"name": "task.app.reserve", "item": "a"}] if items(facts, "reply.app.charge") else [])

    world = World(rules(deadlock)).order(0).run(DAY)
    assert world.stuck == ["dead end: no pending work, no running timer and no goal"]
    assert world.calls == []
    # better rules pick the session up where it is
    world.at(DAY, deploy(world, rules(shop)), {"kind": "check"})
    world.input(DAY + 5000, "delivery", {}).run(2 * DAY)
    return ended(world, "completed", charges=1, reserves=1)


@scenario
def test_rules_that_contradict_themselves_every_pass_are_reported_and_send_nothing():
    def flip(facts):
        return ([] if facts["derived"].get("app", {}).get("note") else [{"name": "derived.app.note", "value": 1}]), []

    def flip_task(facts):
        return [], [] if items(facts, "task.app.charge") else [{"name": "task.app.charge", "item": "o"}]

    def forever_new(facts):
        return [
            {
                "name": "derived.app.note",
                "value": facts["derived"].get("app", {}).get("note", {"value": 0})["value"] + 1,
            }
        ], []

    for function in (flip, flip_task, forever_new):
        world = World(rules(function)).order(0).run(DAY)
        (event,) = world.issues["issue.engine.rules"]["evaluation_failed"]["events"]
        assert "converge" in event["detail"]
        assert world.calls == []
    return world


@scenario
def test_session_that_never_reaches_a_goal_is_reported():
    def no_goal(facts):
        emits, tasks = shop(facts)
        return [e for e in emits if "goal" not in e["name"] and "timer" not in e["name"]], tasks

    world = World(rules(no_goal)).order(0).input(10, "delivery", {}).run(30 * DAY)
    assert world.stuck == ["dead end: no pending work, no running timer and no goal"]
    assert world.passes < 20
    return world


@scenario
def test_person_who_never_answers_is_overdue_and_the_case_can_still_be_closed():
    world = patient().plan("charge", "request", "accepted").plan("charge", "cancel", *["accepted"] * 9).order(0)
    world.run(3 * DAY)
    assert any("overdue task" in reason for reason in world.stuck)
    world.order(3 * DAY, "cancelled").run(6 * DAY)
    assert any("overdue cleanup" in reason for reason in world.stuck)
    world.at(6 * DAY, lambda: world.effects[world.instance("charge")["id"]].update(state="cancelled"))
    return ended(world.run(7 * DAY), "cancelled")


@scenario
def test_goal_reached_without_any_input_or_task():
    world = World(rules(lambda facts: ([{"name": "goal.app.cancelled"}], []))).order(0).run()
    return ended(world, "cancelled")


@scenario
def test_goal_that_disappears_again_does_not_reopen_the_session():
    def once(facts):
        emits, tasks = shop(facts)
        return emits if items(facts, "task.app.charge") or "delivery" not in facts["input"].get(
            "order", {}
        ) else [], tasks

    return delivered(World(rules(once)).order(0))


@scenario
def test_undo_that_waits_for_a_stuck_dependent_names_the_stuck_one():
    world = World().plan("charge", "compensate", "refused: locked").order(0).order(100, "cancelled").run(DAY)
    assert len(world.standing("reserve")) == 1  # nobody releases stock while the money is unclear
    reported(world, "compensation_failed")
    return ended(world.operator(DAY, "settle", "charge").run(2 * DAY), "cancelled", charges=1)
