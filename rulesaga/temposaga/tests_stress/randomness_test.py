"""Randomness: seeded sessions with random faults, lies, timing and changes. A failing seed can be rerun."""

import random

import pytest

from scenarios import DAY, FAULTS, deploy, ended, failing, liar, rules
from support import Case, order
from world import World, shop


@pytest.mark.parametrize("seed", range(300))
def test_random_sessions_end_consistent(seed):
    rand = random.Random(seed)  # noqa: S311
    world = World()
    world.latency, world.pass_latency = rand.choice([0, 5, 45]), rand.choice([0, 3, 20])
    if rand.random() < 0.5:  # answers of parallel calls overtake each other
        world.latency = lambda _: rand.choice([0, 1, 7, 45, 119])
    for domain in ("reserve", "charge", "ship"):
        for op, answers in FAULTS.items():
            world.plan(domain, op, *rand.choices(answers, k=rand.randrange(8)))
    time = 0
    for _ in range(rand.randrange(1, 25)):
        time += rand.choice([0, 1, 7, 60, 900])
        lines = {f"l{n}": rand.randrange(1, 3) for n in range(rand.randrange(1, 4))}
        world.order(time, amount=rand.randrange(3), lines=lines)
    if rand.random() < 0.3:
        world.input(rand.randrange(time + 1), "ship", {"to": "a"})
    world.order(time + rand.randrange(3000), "cancelled").run(100_000)

    # everything pending outside gets paid late: it must all come back
    def pay_all():
        for effect in world.effects.values():
            effect["state"] = "completed" if effect["state"] == "pending" else effect["state"]

    world.at(world.now, pay_all).run(300_000)
    assert world.standing("charge") == world.standing("reserve") == []
    ended(world, "cancelled").check()


@pytest.mark.parametrize("seed", range(300))
def test_random_sessions_end_with_exactly_the_last_order(seed):
    rand = random.Random(seed)  # noqa: S311
    world = World()
    world.latency, world.pass_latency = rand.choice([0, 5, 45]), rand.choice([0, 3, 20])
    if rand.random() < 0.5:  # answers of parallel calls overtake each other
        world.latency = lambda _: rand.choice([0, 1, 7, 45, 119])
    for domain in ("reserve", "charge"):
        for op, answers in FAULTS.items():
            sane = [a for a in answers if a != "refused"] if op == "submit" else answers
            world.plan(domain, op, *rand.choices(sane, k=rand.randrange(8)))
    time = 0
    for sequence in range(rand.randrange(1, 25)):
        time += rand.choice([0, 1, 7, 60, 900])
        lines = {f"l{n}": rand.randrange(1, 3) for n in range(rand.randrange(1, 4))}
        amount = rand.randrange(1000)
        world.input(time, "order", {"status": "open", "amount": amount, "lines": lines}, sequence=sequence)

    def pay_all():
        for effect in world.effects.values():
            effect["state"] = "completed" if effect["state"] == "pending" else effect["state"]

    for step in range(12):  # everything accepted is paid sooner or later, before the deadline
        world.at(time + 300 + step * 700, pay_all)
    world.input(time + 9000, "delivery", {}).run(300_000)
    ended(world, "completed", charges=1, reserves=len(lines)).check()
    (charge,) = world.standing("charge")
    assert world.state["instances"][charge]["params"] == {"amount": amount}
    kept = {
        world.state["instances"][k]["item"]: world.state["instances"][k]["params"]["qty"]
        for k in world.standing("reserve")
    }
    assert kept == lines


@pytest.mark.parametrize("seed", range(400))
def test_random_liars_are_reported_or_consistent(seed):
    world, _ = liar(seed)
    world.run(20 * DAY).check()
    for instance in world.state["instances"].values():
        said = {(e["kind"]) for e in instance["evidence"]}
        sends = [op for _, op, key in world.calls if key == instance["id"] and op in ("submit", "compensate")]
        assert max(sends.count("submit"), sends.count("compensate")) <= 10
        assert len(instance["evidence"]) < 100
        if world.state["completed"]:
            # nothing the party itself said may be left open
            undone = ("undo_completed" in said and "undo_refused" not in said) or "denied" in said
            assert (
                undone
                or not said & {"completed", "completed_invalid"}
                or world.catalog.tasks[instance["type"]].effect != "mutating"
            ), instance
    for name, items in world.issues.items():
        for item in items.values():
            assert name in ("issue.engine.rules", "issue.engine.ingest") or (item["key"] and item["evidence"])


def test_a_liar_never_stops_an_operator_from_closing_the_session():
    for seed in range(150):
        world, _ = liar(seed)
        world.run(20 * DAY)
        for _ in range(6):
            if world.state["completed"]:
                break
            for items in world.issues.values():
                for key, item in items.items():
                    world.operator(world.now, "resolve", key=item.get("key", key))
            world.run(world.now + DAY)
            for instance in world.state["instances"].values():
                if instance["retired"]:
                    world.operator(world.now, "settle", key=instance["id"])
            world.run(world.now + DAY)
        assert world.state["completed"], (seed, world.stuck)


def close_by_hand(world, rand):
    """An operator works on the issues until nothing is left."""
    for _ in range(10):
        if world.state["completed"]:
            return
        if rand.random() < 0.8 and not world.state["sealed"]:
            world.order(world.now, "cancelled")
        for items in world.issues.values():
            for name, item in items.items():
                world.operator(world.now, "resolve", key=item.get("key", name))
        world.run(world.now + DAY)
        for instance in world.state["instances"].values():
            if instance["retired"]:
                world.operator(world.now, "settle", key=instance["id"])
        world.run(world.now + DAY).check()


@pytest.mark.parametrize("seed", range(200))
def test_everything_at_once(seed):
    """Liars, random messages, rules that fail at times, a restored backup, a comparison and an operator who ends it."""
    world, rand = liar(seed)
    end = max(at for at, _, _ in world.queue)
    for _ in range(rand.randrange(1, 4)):
        broken = rand.random() < 0.3
        engine = rules(failing(10**9).function if broken else shop)
        world.at(rand.randrange(end), deploy(world, engine), {"kind": "check"})
    world.at(end, deploy(world, rules(shop)))
    script = [(at, action) for at, _, action in world.queue]
    world.run(rand.randrange(end))
    if rand.random() < 0.7:
        backup, events = world.loop.carried(), len(world.log)
        world.run(world.now + rand.randrange(2000))
        left = [(at, action) for at, action in script if at > world.now]
        world.restore(backup, events).run(world.now + 3000)
        world.compare().run(world.now + 3000)
        world.frozen = False
        world.at(world.now, {"kind": "check"})
        for at, action in left:
            world.at(at, action)
    world.run(max(end, world.now) + DAY).check()
    close_by_hand(world, rand)
    assert world.state["completed"], (seed, world.stuck)
    for instance in world.state["instances"].values():
        assert len(instance["evidence"]) < 100


def test_random_event_order_and_duplicates_keep_invariants():
    for seed in range(150):
        _simulate(random.Random(seed))  # noqa: S311


def _simulate(rand: random.Random) -> None:
    """A provider answers every command; answers arrive in any order, some twice."""
    case = Case()
    charged, refunded, queue, sent = set(), set(), [], []
    case.input(order())
    cancel_at = rand.randrange(6)
    for turn in range(80):
        for command in case.commands[len(sent) :]:
            sent.append(command)
            queue += _answers(rand, command, charged, refunded, case)
        if turn == cancel_at:
            queue.append(case.event(kind="input", name="input.order.details", value=order(status="cancelled")))
        if queue:
            index = rand.randrange(len(queue))
            event = queue[index] if rand.random() < 0.2 else queue.pop(index)
            case.run(event)
        elif case.polls:
            poll = case.polls[0]
            key = poll["key"]
            done = key.removesuffix(".undo") in (refunded if key.endswith(".undo") else charged)
            answer = "completed" if done else "not_found"
            case.run(
                case.event(kind="outcome", instance=poll["instance"], op=poll["op"], status=answer, external_id=key),
                at=case.now + 100,
            )
        elif turn > cancel_at:
            break
    requests = [c["key"] for c in sent if c["op"] == "submit"]
    assert len(set(requests)) == 1
    assert refunded == charged, (sent, case.state["instances"])


def _answers(rand, command, charged, refunded, case):
    instance, op = command["instance"], command["op"]

    def event(kind_op, result, external_id):
        data = {"payment_id": external_id} if result == "completed" else None
        return case.event(
            kind="outcome", instance=instance, op=kind_op, status=result, external_id=external_id, output=data
        )

    if op == "submit":
        charged.add(instance)
        return [event("submit", rand.choice(["pending", "unknown"]), instance), event("reply", "completed", instance)]
    if op == "compensate":
        refunded.add(instance)
        return [event("compensate", "completed", f"r-{instance}")]
    if instance in charged:
        return [event("cancel", "completed", instance)]
    return [event("cancel", "no_effect", instance)]
