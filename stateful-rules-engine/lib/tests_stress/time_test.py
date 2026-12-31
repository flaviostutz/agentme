"""Time: deadlines, delays and very long waits, hit exactly on their edge."""

import pytest

from scenarios import DAY, delivered, ended, rules, scenario
from world import Rules, World, held, shop, shop_catalog


@scenario
def test_dispatch_delay_replaces_unsent_requests():
    world = World(catalog=shop_catalog(charge={"dispatch_delay": 100}))
    delivered(world.order(0, amount=1).order(50, amount=2).order(90, amount=3))
    assert world.ops("charge") == ["invoke"]
    return world


@scenario
def test_refused_payment_expires_at_the_deadline():
    return ended(World().plan("charge", "invoke", "refused").order(0).run(), "expired")


@scenario
def test_slow_calls_do_not_shorten_the_visibility_delay():
    # the call takes 100 s: "not found" counts 80 s after it ended, not after it was planned
    world = World(catalog=shop_catalog(charge={"visibility_delay": 80, "poll_every": 10}))
    world.latency = 100
    world.at(150, lambda: setattr(world, "latency", 0))  # only the first requests are slow
    world.plan("charge", "invoke", "lost").order(0).input(5000, "delivery", {}).run()
    first, second = [at for at, op, key in world.calls if op == "invoke" and ".charge." in key]
    assert second - (first + 100) >= 80
    return ended(world, "completed", charges=1, reserves=1)


@scenario
def test_unsent_shipment_can_change_without_approval():
    world = World(catalog=shop_catalog(ship={"effect": "irreversible", "on_change": "approval", "dispatch_delay": 100}))
    world.order(0).input(10, "ship", {"to": "a"}).input(20, "ship", {"to": "b"}).run(1000)
    assert world.ops("ship") == ["invoke"]
    return delivered(world)


@scenario
def test_payment_at_the_second_of_the_deadline():
    world = World().plan("charge", "invoke", "accepted").order(0).webhook(10_000, "charge", "applied").run(DAY)
    assert world.state["goal"] is None  # paid wins: the deadline rule needs an unpaid order
    return delivered(world, at=DAY)


@scenario
def test_payment_after_the_deadline_is_refunded():
    world = World().plan("charge", "invoke", "accepted").plan("charge", "cancel", "refused").order(0).pay(10_500)
    return ended(world.run(), "expired")


@scenario
def test_sixty_days_of_waiting_cost_few_passes():
    world = World(catalog=shop_catalog(charge={"poll_every": 3600}))
    world.plan("charge", "invoke", "accepted")
    world.processor.engine = Rules(lambda f: ([e for e in shop(f)[0] if "timer" not in e["name"]], shop(f)[1]))
    world.order(0).run(60 * DAY)
    assert world.passes < 10
    world.pay(60 * DAY).input(61 * DAY, "delivery", {}).run(70 * DAY)
    return ended(world, "completed", charges=1, reserves=1)


@pytest.mark.parametrize("delay", [0, 3, 20])
def test_payment_at_every_second_around_the_deadline(delay):
    outcomes = set()
    for second in range(9_960, 10_040):
        world = World().plan("charge", "invoke", "accepted").plan("charge", "cancel", *["refused"] * 3)
        world.pass_latency, world.latency = delay, delay
        world.order(0).webhook(second, "charge", "applied").run(60_000)
        paid = world.state["goal"] is None
        outcomes.add(paid)
        assert len(world.standing("charge")) == (1 if paid else 0), second
        assert paid or world.state["completed"], (second, world.stuck)
        world.check()
    assert outcomes == {True, False}  # before the deadline paid, after it refunded, never anything else


@pytest.mark.parametrize("answer", ["ok", "accepted", "timeout", "lost"])
def test_cancel_at_every_second_of_a_running_payment(answer):
    for second in range(130):
        world = World(catalog=shop_catalog(charge={"poll_every": 20, "visibility_delay": 7}))
        world.latency, world.pass_latency = 40, 3
        world.plan("charge", "invoke", answer).order(0).order(second, "cancelled").run()
        ended(world, "cancelled").check()
        assert world.ops("charge").count("compensate") <= 1


def test_late_success_at_every_second_around_completion():
    for second in range(95, 175):
        world = World().plan("charge", "invoke", "accepted").order(0).order(100, "cancelled")
        world.webhook(second, "charge", "applied").run(DAY)
        if any(isinstance(entry[2], dict) or callable(entry[2]) for entry in world.queue):
            # it arrived after completion
            assert held(world.late()) == [world.instance("charge")["id"]]
            assert world.state["completed"]
            continue
        ended(world, "cancelled").check()


@scenario
def test_all_workers_down_for_a_year():
    world = World().plan("charge", "invoke", "accepted").order(0).run(50)
    world.now = 365 * DAY  # deadline and polls passed long ago; everything is due in the same second
    world.run(366 * DAY)
    assert len(world.calls) < 10
    return ended(world, "expired")


@scenario
def test_deadline_of_zero_seconds_fires_at_once():
    def at_once(facts):
        emits, tasks = shop(facts)
        return [{**e, "value": {**e["value"], "seconds": 0}} if "timer" in e["name"] else e for e in emits], tasks

    world = World(rules(at_once)).order(10).run()
    assert world.effects == {}
    return ended(world, "expired")


@scenario
def test_changed_order_starts_its_deadline_again():
    world = World().plan("charge", "invoke", *["accepted"] * 2).order(0, amount=1).order(9_999, amount=2)
    world.run(19_000)
    assert world.state["goal"] is None
    return ended(world.run(), "expired")


@scenario
def test_clock_that_jumps_back_does_not_repeat_or_forget():
    # another machine with a slower clock takes over
    world = World().plan("charge", "invoke", "timeout").order(0).run(500)
    world.now = 100
    world.order(110, amount=7).run(5000)
    assert len(world.standing("charge")) == 1
    return delivered(world)
