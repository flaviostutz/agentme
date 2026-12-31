"""Operator actions against live sessions: pause, resume, stops, releases and retries, mixed with faults.

The world checks after every pass that nothing paused or stopped was sent, that no timer fired while
standing still and that labels agree with the state; `check` judges the outside world at the end.
"""

import random

import pytest

from scenarios import DAY, FAULTS, ended, failing
from world import World, shop_catalog


def lingering(world_type: type[World] = World) -> World:
    """A world whose sessions stay open long after the goal, so that an operator can still undo."""
    long = {"late_window": 1_000_000}
    return world_type(catalog=shop_catalog(reserve=long, charge=long))


def paid_order(world: World) -> World:
    return world.order(1).pay(200).input(6000, "delivery", {})


def end_of(world: World) -> tuple:
    return (world.state["goal"], len(world.standing("charge")), len(world.standing("reserve")))


def test_resume_after_a_long_pause_reaches_the_same_result_as_never_pausing():
    plain = paid_order(World()).run()
    paused = paid_order(World().pause(2)).resume(30 * DAY)
    paused.run(40 * DAY)
    paused.check()
    assert end_of(paused) == end_of(plain) == ("goal.app.completed", 1, 1)


def test_order_created_during_a_pause_gets_its_full_deadline_after_resume():
    world = World()
    world.plan("charge", "invoke", "accepted")  # never paid, so the deadline matters
    world.pause(1).order(5).resume(50_000).run(50_000 + 9_000)
    assert world.state["goal"] is None, "the 10 000 second deadline started at resume"
    world.run(50_000 + 11_000)
    assert world.state["goal"] == "goal.app.expired"
    world.check()


def test_deadline_does_not_fire_during_a_pause():
    world = World()
    world.plan("charge", "invoke", "accepted")
    world.order(1).pause(8_000).run(60_000)
    assert world.state["goal"] is None
    assert not [f for f in world.state["timers"]["timer.app.deadline"].values() if f["fired_at"]]
    world.resume(60_000).run(60_000 + 1_900)
    assert world.state["goal"] is None, "2 000 seconds were left"
    world.run(60_000 + 2_100)
    assert world.state["goal"] == "goal.app.expired"
    world.run()
    world.check()


@pytest.mark.parametrize("order", ["pause,stop,resume,lift", "pause,stop,lift,resume", "stop,pause,lift,resume",
                                   "stop,pause,resume,lift"])  # fmt: skip
def test_pause_and_stop_overlapping_in_any_order_extend_timers_once(order):
    world = World().order(1)
    world.plan("reserve", "invoke", "lost")
    for number, step in enumerate(order.split(",")):
        at = 1_000 + number * 1_000
        {"pause": world.pause, "resume": world.resume, "lift": world.lift,
         "stop": lambda t: world.stop(t, "reserve")}[step](at)  # fmt: skip
    world.run(5_000)
    timer = world.state["timers"]["timer.app.deadline"]["o"]
    assert world.state["wait_since"] is None
    # frozen from the first to the last of the four steps, whatever the order, or less if a stop held nothing
    assert 0 < timer["started_at"] - 1 <= 3_000 + 3_600
    world.pay(20_000, "reserve").run()
    world.check()


def test_stop_during_an_in_flight_call_lift_and_stop_again_during_release():
    world = World()
    world.latency = 100
    world.order(1).stop(50, "charge").run(400)
    assert world.ops("charge") == []
    assert world.state["blocked"]
    world.release(401).stop(402, "charge").run(5_000)
    world.lift(5_000).run(6_000)
    assert world.ops("charge") == ["invoke"]
    world.pay(6_000).input(7_000, "delivery", {}).run()
    ended(world, "completed", charges=1, reserves=1).check()


def test_cancellation_while_a_request_is_held_sends_nothing():
    world = World().stop(0, "reserve", "invoke").order(1).order(100, "cancelled").lift(200).run()
    assert world.ops("reserve") == []
    ended(world, "cancelled").check()


def test_status_only_stop_does_not_expire_a_paid_order():
    world = World().order(1).stop(50, "charge", "status").pay(100).run(60_000)
    assert world.state["goal"] is None, "the deadline waits while the question cannot be asked"
    world.lift(60_000).input(70_000, "delivery", {}).run()
    ended(world, "completed", charges=1, reserves=1).check()


def test_paused_session_with_nothing_pending_does_not_complete():
    world = World().order(1).pay(200).input(300, "delivery", {}).pause(2).resume(10_000).run(5_000)
    assert not world.state["completed"]
    world.run()
    assert world.state["completed"]
    world.check()


def test_reply_arriving_while_paused_is_recorded_and_nothing_is_sent():
    world = World()
    world.plan("charge", "invoke", "accepted")
    world.order(1).pause(100).webhook(200, "charge", "applied").run(250)
    assert world.facts["reply"]["app"]["charge"]
    world.order(300, "cancelled").run(10_000)
    assert world.ops("charge") == ["invoke"]
    world.resume(10_000).run()
    ended(world, "cancelled").check()


def test_events_cancels_and_amount_changes_during_a_pause_then_resume():
    world = World().order(1).pay(100).pause(200)
    for number, amount in enumerate((200, 300, 400)):
        world.order(300 + number * 100, amount=amount)
    world.order(900, "cancelled").run(20_000)
    assert world.ops("charge") == ["invoke"]
    world.resume(20_000).run()
    ended(world, "cancelled").check()


def test_rules_that_replace_a_task_during_a_pause_do_not_trip_the_repeat_limit():
    world = World(catalog=shop_catalog(charge={"key_facts": ("input.order.details.amount",), "max_repeats": 2}))
    world.order(1).pause(100)
    for number in range(8):
        world.order(200 + number, amount=number % 2 + 500)
    world.resume(1_000).pay(2_000, gen=9).run(3_000)
    assert not [i for i in world.state["instances"].values() if i.get("looping")]


def test_failed_evaluation_while_paused_is_fixed_and_resumed():
    world = World(rules=failing(3)).order(1).pause(2).resume(2_000).pay(3_000).input(4_000, "delivery", {})
    world.run()
    ended(world, "completed", charges=1, reserves=1).check()


def test_reopen_while_paused():
    world = World().pause(1).order(2, "cancelled").run(100)
    assert (world.state["goal"], world.state["completed"]) == ("goal.app.cancelled", False)
    world.order(200).operator(300, "reopen").run(1_000)
    assert world.ops("reserve") == []
    world.resume(1_000).pay(2_000).input(3_000, "delivery", {}).run()
    ended(world, "completed", charges=1, reserves=1).check()


def test_retry_brings_the_next_call_forward_and_never_sends_twice():
    world = World()
    world.plan("charge", "invoke", "lost")
    world.order(1)
    for at in range(2, 60, 3):
        world.at(at, {"kind": "retry", "actor": "ops"})
    world.run(1_000)
    assert len(world.standing("charge")) <= 1
    world.pay(2_000).input(3_000, "delivery", {}).run()
    ended(world, "completed", charges=1, reserves=1).check()


def _chaos(world: World, rand: random.Random, end: int) -> None:
    """Operator actions at random times, many of them pointless or repeated."""
    for _ in range(rand.randrange(1, 30)):
        at = rand.randrange(end)
        domain = rand.choice(["reserve", "charge"])
        choice = rand.randrange(8)
        if choice == 0:
            world.pause(at)
        elif choice == 1:
            world.resume(at)
        elif choice == 2:
            world.stop(at, domain, *rand.sample(["invoke", "cancel", "compensate", "status"], rand.randrange(1, 5)))
        elif choice == 3:
            world.lift(at, rand.choice(["", domain]))
        elif choice == 4:
            world.release(at)
        else:
            world.at(at, {"kind": rand.choice(["retry", "claim", "release", "note"]), "actor": f"a{choice}"})
    world.resume(end).lift(end)


@pytest.mark.parametrize("seed", range(500))
def test_random_operations_among_random_events_stay_consistent(seed):
    rand = random.Random(seed)  # noqa: S311
    world = World()
    world.latency, world.pass_latency = rand.choice([0, 5, 45]), rand.choice([0, 3, 20])
    for domain in ("reserve", "charge"):
        for op, answers in FAULTS.items():
            sane = [a for a in answers if a != "refused"] if op == "invoke" else answers
            world.plan(domain, op, *rand.choices(sane, k=rand.randrange(6)))
    time = 0
    for sequence in range(rand.randrange(1, 12)):
        time += rand.choice([0, 1, 7, 60, 900])
        world.input(time, "order", {"status": "open", "amount": rand.randrange(1000)}, sequence=sequence)
    cancels = rand.random() < 0.5
    if cancels:
        world.order(rand.randrange(time + 3000), "cancelled", sequence=1_000)
    _chaos(world, rand, time + 4_000)

    def pay_all():
        for effect in world.effects.values():
            effect["state"] = "applied" if effect["state"] == "pending" else effect["state"]

    world.at(time + 5_000, pay_all).run(time + 6_000)
    world.at(world.now, pay_all).run(time + 300_000)
    assert world.state["paused"] is None
    assert not world.state["blocked"]
    assert len(world.standing("charge")) <= 1
    world.check()


@pytest.mark.parametrize("seed", range(200))
def test_operations_do_not_change_where_a_session_ends(seed):
    rand = random.Random(seed)  # noqa: S311
    ends = []
    for disturbed in (False, True):
        inner = random.Random(seed)  # noqa: S311
        world = World()
        world.order(1, amount=inner.randrange(1000))
        world.order(500, amount=inner.randrange(1000))
        final = 40_000
        if disturbed:
            _chaos(world, rand, 4_000)
        world.run(final - 1)

        def pay_all(world=world):
            for effect in world.effects.values():
                effect["state"] = "applied" if effect["state"] == "pending" else effect["state"]

        world.at(final, pay_all).input(final + 500, "delivery", {}).run()
        world.check()
        ends.append(end_of(world))
    assert ends[0] == ends[1]


class UndoWorld(World):
    """Also checks that stock is never given back while the charge built on it stands."""

    def _perform(self, command: dict) -> dict:
        if command["op"] == "compensate" and command["type"] == "task.app.reserve" and self.standing("charge"):
            self.violations.append("reserve undone while the charge stands")
        return super()._perform(command)


def test_undo_after_completion_goes_from_the_dependent_task_down():
    world = paid_order(lingering(UndoWorld)).run(20_000)
    world.operator(world.now + 1, "undo", "reserve").run(30_000)
    assert world.ops("reserve") == ["invoke"], "refused while the charge stands"
    ((key, problem),) = world.state["issues"]["issue.engine.ingest"].items()
    assert problem[0]["kind"] == "undo_rejected"
    assert not world.state["completed"], "open until someone reads the refusal"
    world.operator(world.now + 1, "resolve", key=key).operator(world.now + 2, "undo", "charge").run(40_000)
    world.operator(world.now + 1, "undo", "reserve").run(50_000)
    ended(world.run(3_000_000), "completed", charges=0, reserves=0).check()


@pytest.mark.parametrize("seed", range(300))
def test_random_undos_after_completion_stay_consistent(seed):
    rand = random.Random(seed)  # noqa: S311
    world = paid_order(lingering(UndoWorld)).run(20_000)
    world.latency, world.pass_latency = rand.choice([0, 5, 45]), rand.choice([0, 3, 20])
    for domain in ("reserve", "charge"):
        for op in ("compensate", "status"):
            world.plan(domain, op, *rand.choices(FAULTS[op], k=rand.randrange(4)))
    start = world.now
    for _ in range(rand.randrange(1, 12)):
        at, domain = start + rand.randrange(3_000), rand.choice(["reserve", "charge"])
        choice = rand.randrange(6)
        if choice == 0:
            world.pause(at)
        elif choice == 1:
            world.resume(at)
        elif choice == 2:
            world.stop(at, domain, "compensate")
        elif choice == 3:
            world.lift(at)
        else:
            world.operator(at, "undo", domain)
    world.resume(start + 4_000).lift(start + 4_000).run(start + 300_000)
    assert world.state["goal"] == "goal.app.completed"
    for domain in ("reserve", "charge"):
        undone = world.instance(domain)["retired"]
        assert bool(world.standing(domain)) != undone, f"{domain} undone: {undone}"
    world.run(3_000_000).check()
