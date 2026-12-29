"""Rule changes: new, broken, older or renamed rules and schemas while sessions are open."""

import random

import pytest

from scenarios import (
    DAY,
    bare,
    catalog_v2,
    delivered,
    deploy,
    ended,
    failing,
    one_charge_per_item,
    renamed,
    rules,
    scenario,
)
from stateful_rules.app.evaluation.ports import EvaluationError
from stateful_rules.app.evaluation.processor import Processor
from stateful_rules.app.facts.catalog import Catalog, Goal
from world import Rules, World, items, shop, shop_catalog


@scenario
def test_evaluation_failure_is_retried_without_a_new_event():
    world = World(failing(3)).order(0).run(5000)
    assert len(world.standing("charge")) == 1
    return delivered(world)


@scenario
def test_pass_on_an_old_worker_is_picked_up_by_the_new_one():
    world = World(Rules(shop, version=2)).order(0, amount=1).run(50)
    world.at(100, deploy(world, Rules(shop))).order(101, amount=2).run(150)
    assert "issue.engine" in world.issues
    world.at(200, deploy(world, Rules(shop, version=2))).run(5000)
    assert world.instance("charge", 2)["params"] == {"amount": 2}
    return delivered(world)


@scenario
def test_same_version_with_other_rules_is_held_and_reported():
    world = World().order(0, amount=1).run(50)
    world.at(100, deploy(world, Rules(lambda facts: ([], []), digest="b"))).order(101).run(1000)
    assert len(world.standing("charge")) == 1
    assert "issue.engine" in world.issues
    return world


@scenario
def test_new_rules_during_a_refund_do_not_disturb_it():
    world = World().plan("charge", "compensate", "accepted").order(0, amount=1).order(100, amount=2)
    world.at(150, deploy(world, Rules(shop, version=2))).order(200, amount=3)
    return delivered(world.webhook(300, "charge", "applied", undo=True))


@scenario
def test_change_made_while_rules_failed_survives_a_schema_migration():
    world = World(Rules(bare)).order(0, amount=1).run(50)

    world.at(100, deploy(world, Rules(failing(10**6).function, version=2))).order(101, amount=2).run(150)
    world.at(200, deploy(world, Rules(renamed, version=3)), catalog_v2(world))
    world.input(201, "delivery", {}).run()
    assert world.ops("charge") == ["request", "compensate", "request"]
    return ended(world, "completed", charges=1, reserves=1)


@scenario
def test_renamed_key_path_does_not_crash_the_session():
    world = World(Rules(bare)).order(0).run(50)
    world.at(100, deploy(world, Rules(renamed, version=2)), catalog_v2(world, "input.order.nothing"))
    world.input(101, "ship", {"to": "a"}).run(1000)
    assert "issue.engine" in world.issues
    return world


@scenario
def test_older_worker_never_restamps_newer_data():
    world = World(Rules(renamed), shop_catalog()).at(0, lambda: None)
    old = world.catalog
    catalog_v2(world)()
    world.input(0, "order", {"status": "open", "total": 5}).run(50)
    world.catalog = world.processor.catalog = old
    world.input(100, "ship", {"to": "a"}).run(1000)
    assert world.state["schema"] == 2
    assert "migration_failed" in world.issues["issue.engine"]
    catalog_v2(world)()
    return delivered(world)


def without_stock(facts):
    """Reservations are no longer needed; charge at once."""
    emits, tasks = shop({**facts, "reply": {**facts["reply"], "reserve": everything_reserved(facts)}})
    return emits, [t for t in tasks if t["name"] != "task.reserve"]


def everything_reserved(facts):
    lines = facts["input"].get("order", {}).get("value", {}).get("lines") or {"l1": 1}
    return {"value": {"items": {line: {} for line in lines}}}


def with_fee(facts):
    """A fee is added, so every charge changes."""
    emits, tasks = shop(facts)
    return emits, [
        {**t, "params": {"amount": t["params"]["amount"] + 5}} if t["name"] == "task.charge" else t for t in tasks
    ]


def split_payment(facts):
    """Deposit and rest instead of one charge."""
    emits, tasks = shop(facts)
    both = [{**t, "item": part} for t in tasks if t["name"] == "task.charge" for part in ("deposit", "rest")]
    paid = {"deposit", "rest"} <= set(items(facts, "reply.charge"))
    emits = [e for e in emits if e["name"] != "goal.completed"]
    if paid and "delivery" in facts["input"]:
        emits.append({"name": "goal.completed"})
    return emits, [t for t in tasks if t["name"] != "task.charge"] + both


def broken(_):
    msg = "typo in a rule"
    raise EvaluationError(msg)


VARIANTS = {
    "shop": shop,
    "without_stock": without_stock,
    "with_fee": with_fee,
    "split": split_payment,
    "broken": broken,
}


@pytest.mark.parametrize("name", [name for name in VARIANTS if name != "broken"])
@pytest.mark.parametrize("moment", [0, 1, 40, 61, 75, 300])
def test_open_order_adapts_to_new_rules_at_any_moment(name, moment):
    world = World()
    world.latency, world.pass_latency = 30, 2
    world.order(0).at(moment, deploy(world, rules(VARIANTS[name], 2)), {"kind": "check"}).run(5000)
    world.input(5000, "delivery", {}).run()
    charges, reserves = 2 if name == "split" else 1, 0 if name == "without_stock" else 1
    ended(world, "completed", charges=charges, reserves=reserves).check()
    amounts = {world.state["instances"][key]["params"]["amount"] for key in world.standing("charge")}
    assert amounts == {105 if name == "with_fee" else 100}
    assert world.state["rules"]["version"] == 2


@pytest.mark.parametrize("seed", range(200))
def test_random_deployments_during_random_orders(seed):
    rand = random.Random(seed)  # noqa: S311
    world = World()
    world.latency, world.pass_latency = lambda _: rand.choice([0, 1, 20, 90]), rand.choice([0, 3, 20])
    for domain in ("reserve", "charge"):
        world.plan(domain, "request", *rand.choices(["ok", "accepted", "lost", "timeout"], k=rand.randrange(6)))
        world.plan(domain, "compensate", *rand.choices(["ok", "lost", "timeout"], k=rand.randrange(4)))
    time, names = 0, list(VARIANTS)
    for version in range(2, rand.randrange(3, 9)):
        time += rand.choice([1, 30, 200, 900])
        world.at(time, deploy(world, rules(VARIANTS[rand.choice(names)], version)), {"kind": "check"})
        if rand.random() < 0.6:
            world.order(time + rand.randrange(60), amount=rand.randrange(5))
    last = rand.choice([name for name in names if name != "broken"])

    def pay_all():
        for effect in world.effects.values():
            effect["state"] = "applied" if effect["state"] == "pending" else effect["state"]

    amount = rand.randrange(5)
    world.at(time + 1000, deploy(world, rules(VARIANTS[last], 20))).order(0).order(time + 1000, amount=amount)
    for step in range(10):
        world.at(time + 1200 + step * 700, pay_all)
    world.input(time + 9000, "delivery", {}).run(300_000)
    ended(world, "completed", charges=2 if last == "split" else 1, reserves=0 if last == "without_stock" else 1).check()
    one_charge_per_item(world)
    amounts = {world.state["instances"][key]["params"]["amount"] for key in world.standing("charge")}
    assert amounts == {amount + 5 if last == "with_fee" else amount}


@scenario
def test_shorter_deadline_that_already_passed_fires_at_once():
    def impatient(facts):
        emits, tasks = shop(facts)
        return [{**e, "value": {**e["value"], "seconds": 60}} if "timer" in e["name"] else e for e in emits], tasks

    world = World().plan("charge", "request", "accepted").order(0).run(5000)
    world.at(5000, deploy(world, rules(impatient, 2)), {"kind": "check"}).run(5300)
    assert world.state["goal"] == "goal.expired"
    return ended(world.run(), "expired")


@scenario
def test_finished_order_ignores_new_rules():
    world = World().order(0).input(100, "delivery", {}).run(120)
    world.at(120, deploy(world, rules(with_fee, 2)), {"kind": "check"})
    return ended(world.run(), "completed", charges=1, reserves=1)


@scenario
def test_events_during_two_days_of_broken_rules_are_kept_and_applied():
    world = World().order(0, amount=1).run(100)
    world.at(100, deploy(world, rules(broken, 2))).order(200, amount=2).order(300, amount=3).run(DAY)
    assert len(world.standing("charge")) == 1
    assert "evaluation_failed" in world.issues["issue.engine"]
    world.at(DAY, deploy(world, rules(shop, 3))).run(DAY + 1000)  # retried without any event
    assert world.issues == {}
    world.input(DAY + 1000, "delivery", {}).run(2 * DAY)
    (charge,) = world.standing("charge")
    assert world.state["instances"][charge]["params"] == {"amount": 3}
    return ended(world, "completed", charges=1, reserves=1)


@scenario
def test_cancel_during_broken_rules_waits_but_running_refunds_go_on():
    world = World().plan("charge", "compensate", "accepted").order(0, amount=1).order(100, amount=2).run(120)
    world.at(120, deploy(world, rules(broken, 2))).webhook(200, "charge", "applied", undo=True)
    world.order(300, "cancelled").run(1000)
    assert world.ops("charge") == ["request", "compensate"]  # no new payment while the rules are unknown
    return ended(world.at(1000, deploy(world, rules(shop, 3))).run(), "cancelled")


def test_worker_without_a_task_type_leaves_the_session_untouched():
    world = World().order(0).run(100)
    state = world.state
    fewer = Catalog(list(world.catalog.facts.values()), [], [Goal("goal.cancelled")])
    with pytest.raises(EvaluationError, match=r"does not know the task types \['task.charge', 'task.reserve'\]"):
        Processor(fewer, world.processor.engine).process(state, [{"kind": "check", "id": "c"}], 200)
    assert world.state == state
