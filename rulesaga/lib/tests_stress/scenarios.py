"""Shared by the stress tests: how a dry run is judged, and shops with special rules."""

import asyncio
import functools
import random
from collections.abc import Callable

from rulesaga.adapters.temporal.runtime import SessionBusyError
from rulesaga.app.evaluation.ports import EvaluationError
from world import Rules, World, shop, shop_catalog

DAY = 86_400


def scenario(function: Callable[[], World]) -> Callable[[], None]:
    """A dry run: afterwards the outside world must be consistent, or the session must report why not."""

    @functools.wraps(function)
    def run() -> None:
        function().check()

    return run


def ended(world: World, goal: str, *, charges: int = 0, reserves: int = 0) -> World:
    assert world.state["completed"], (world.stuck, world.now, world.calls[-10:])
    assert world.state["goal"] == f"goal.app.{goal}"
    assert len(world.standing("charge")) == charges
    assert len(world.standing("reserve")) == reserves
    return world


def delivered(world: World, at: int = 5000) -> World:
    return ended(world.input(at, "delivery", {}).run(), "completed", charges=1, reserves=1)


def cancelled(world: World, at: int = 5000) -> World:
    return ended(world.order(at, "cancelled").run(), "cancelled")


def deploy(world, engine):
    def act():
        world.processor.engine = engine

    return act


def failing(times):
    left = [times]

    def rules(facts):
        left[0] -= 1
        if left[0] >= 0:
            msg = "boom"
            raise EvaluationError(msg)
        return shop(facts)

    return Rules(rules)


def bare(facts):
    emits, tasks = shop(facts)
    return emits, [{**t, "params": {} if t["name"] == "task.app.charge" else t["params"]} for t in tasks]


def reported(world: World, kind: str, domain: str = "charge", gen: int = 1) -> dict:
    """The issue is open, blocks completion and holds what an operator needs to ask the provider."""
    assert not world.state["completed"], f"completed without reporting {kind}"
    key = world.instance(domain, gen)["id"]
    item = world.issues.get(f"issue.app.{domain}", {}).get(f"task.app.{domain}:{key}")
    assert item, f"no issue about {key}"
    assert kind in [event["kind"] for event in item["events"]], item["events"]
    assert item["key"] == key  # the idempotency key the provider knows
    assert item["external_id"] or not world.effects.get(key)  # the provider's own reference
    assert item["evidence"]
    assert all({"kind", "at", "event"} <= set(entry) for entry in item["evidence"])
    assert any(key in reason for reason in world.stuck)
    return item


def delivered_at(world: World, at: int) -> World:
    return ended(world.input(at, "delivery", {}).run(), "completed", charges=1, reserves=1)


def patient(**charge) -> World:
    """A shop whose deadline never fires during the scenario."""

    def without_deadline(facts):
        emits, tasks = shop(facts)
        return [e for e in emits if not e["name"].startswith("timer")], tasks

    return World(Rules(without_deadline), shop_catalog(charge=charge))


ANSWERS = ("pending", "completed", "no_effect", "refused", "not_found", "unknown")


def liar(seed: int) -> tuple[World, random.Random]:
    rand = random.Random(seed)  # noqa: S311
    world = World(catalog=shop_catalog(charge={"supports_cancel": seed % 5 != 0}))
    world.latency, world.pass_latency = lambda _: rand.choice([0, 1, 7, 45, 119]), rand.choice([0, 3, 20])
    options = ["ok"] * 6 + ["lost", "timeout"] + [f"{how} {a}" for how in ("says", "does, says") for a in ANSWERS]
    for domain in ("reserve", "charge", "ship"):
        for op in ("submit", "poll", "cancel", "compensate", "poll_undo"):
            world.plan(domain, op, *rand.choices(options, k=rand.randrange(8)))
    time = 0
    for _ in range(rand.randrange(1, 10)):
        time += rand.choice([0, 7, 60, 900])
        world.order(time, amount=rand.randrange(3), lines={f"l{n}": 1 for n in range(rand.randrange(1, 4))})

    def shout():  # an unasked, random message about any task
        known = sorted(world.state["instances"])
        if not known:
            return None
        event = {"kind": "outcome", "op": "reply", "status": rand.choice(ANSWERS[:4]), "final": rand.random() < 0.1}
        key = rand.choice(known)
        external_id = rand.choice([key, key, "other", None])
        return {
            **event,
            "instance": key + rand.choice(["", "", ".undo"]),
            "external_id": external_id,
            "output": {"receipt": key},
        }

    for _ in range(rand.randrange(12)):
        world.at(rand.randrange(time + 4000), shout)
    world.order(time + rand.randrange(3000), "cancelled")
    return world, rand


FAULTS = {
    "submit": ("ok", "ok", "pending", "lost", "timeout", "refused"),
    "poll": ("ok", "ok", "lost"),
    "cancel": ("ok", "ok", "lost", "timeout", "refused"),
    "compensate": ("ok", "ok", "lost", "timeout"),
}


def rules(function: Callable[[dict], tuple[list, list]]) -> Rules:
    return Rules(function)


def one_charge_per_item(world: World) -> None:
    """Never two standing effects of the same kind for the same item: that is double spending."""
    for domain in ("charge", "reserve"):
        standing = [key.split(".")[4] for key in world.standing(domain)]
        assert len(standing) == len(set(standing)), (domain, world.standing(domain))


async def patiently(send) -> int:
    """Do what a source does when told to come back later; returns how often it was told."""
    refused = 0
    while True:
        try:
            await send()
        except SessionBusyError:
            refused += 1
            await asyncio.sleep(0.5)
        else:
            return refused
