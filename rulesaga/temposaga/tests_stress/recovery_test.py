"""Recovery: killed workers, restored backups and sessions whose state is gone."""

import asyncio
import os
import random
import signal
import sys
from pathlib import Path

import pytest
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider
from temporalio.service import RPCError

from scenarios import cancelled, delivered, ended, scenario
from support import CATALOG, CONFIG, ENGINE, SECRET, key, order, real_server, running
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.config import TempoConfig
from temposaga.adapters.temporal.runtime import SessionNotFoundError, Sessions, worker
from temposaga.app.evaluation.monitor import stuck, unchecked
from temposaga.app.evaluation.processor import Processor
from temposaga.app.saga.contract import Context
from world import World, held


def test_payment_after_completion_is_kept_as_an_issue_of_the_late_session():
    world = cancelled(World().plan("charge", "submit", "pending").order(0), at=100)
    world.webhook(world.now + 1, "charge", "completed").webhook(world.now + 2, "charge", "completed")
    assert held(world.late()) == [world.instance("charge")["id"]]
    assert world.ops("charge") == ["submit", "cancel"], "a person decides: nothing is sent"


@scenario
def test_restored_backup_finds_the_payment_instead_of_sending_it():
    world = World()
    world.once = True
    world.latency = 10
    world.order(0).run(15)
    backup, events = world.loop.carried(), len(world.log)  # stock is reserved, the charge comes next
    world.order(200, amount=7).run(1000)
    made = dict(world.effects)
    world.restore(backup, events).run(2000)
    assert unchecked(world.state, world.catalog) == []
    assert world.effects == made
    world.frozen = False
    return delivered(world.at(2000, {"kind": "check"}))


@scenario
def test_restored_backup_does_not_refund_again():
    world = World().order(0).run(50)
    backup, events = world.loop.carried(), len(world.log)
    world.order(100, "cancelled").run(1000)
    refunds = world.ops("charge").count("compensate")
    world.restore(backup, events).run(world.now + 1000)
    world.frozen = False
    world.at(world.now, {"kind": "check"}).run()
    assert world.ops("charge").count("compensate") == refunds == 1
    return ended(world, "cancelled")


@pytest.mark.parametrize("seed", range(150))
def test_random_restores_send_nothing_twice(seed):
    rand = random.Random(seed)  # noqa: S311
    world = World()
    world.once = True
    world.latency, world.pass_latency = lambda _: rand.choice([0, 1, 20, 90]), rand.choice([0, 3, 20])
    time = 0
    for _ in range(rand.randrange(1, 8)):
        time += rand.choice([200, 900, 2000])
        world.order(time, amount=rand.randrange(100), lines={f"l{n}": 1 for n in range(rand.randrange(1, 4))})
    script = [(at, action) for at, _, action in world.queue]
    world.run(rand.randrange(time + 200))
    backup, events = world.loop.carried(), len(world.log)
    world.run(world.now + rand.randrange(3000))
    left = [(at, action) for at, action in script if at > world.now]
    world.restore(backup, events).run(world.now + 4000)
    assert unchecked(world.state, world.catalog) == []
    # effects of tasks that the backup never saw come back from the party's own list, before anything is sent
    world.compare().run(world.now + 4000)
    assert set(world.effects) <= set(world.state["instances"])
    world.frozen = False
    for at, action in left:
        world.at(at, action)
    end = max(world.now, time) + 20_000
    world.at(world.now, {"kind": "check"}).order(end, "cancelled").run(end + 200_000)
    ended(world, "cancelled").check()


def test_payment_for_a_session_that_is_gone_is_kept_as_an_issue():
    async def scenario():
        async with running(PaymentProvider()) as (env, sessions):
            await sessions.send_input("o1", "input.order.details", order(), event_id="open")
            await env.sleep(5)
            await env.client.get_workflow_handle("o1").terminate()
            reply = {"kind": "outcome", "op": "reply", "instance": key("o1", "open"), "status": "completed"}
            for session_id in ("o1", "expired"):
                await sessions.send(session_id, {**reply, "external_id": "pay-1"})
                await env.sleep(5)
                held = await sessions.state(f"{session_id}.late")
                (reason,) = stuck(held, CATALOG, 0)
                assert "issue.engine.ingest" in reason
            await sessions.send("o1.late", {"kind": "resolve", "instance": reply["instance"], "actor": "ops"})
            await env.sleep(5)
            assert (await sessions.state("o1.late"))["completed"]

    asyncio.run(scenario())


WORKER = Path(__file__).with_name("crash_worker.py")
CRASH_POINTS = [
    f"{what}-{when}"
    for what in ("first-pass", "charge", "last-pass", "refund", "cancel")
    for when in ("before", "after")
]


async def keep_alive(command: list[str], deaths: list[int]) -> None:
    """Restart the worker whenever it dies, as a deployment platform does."""
    while True:
        path = os.pathsep.join(entry for entry in sys.path if entry)
        process = await asyncio.create_subprocess_exec(*command, env={**os.environ, "PYTHONPATH": path})
        try:
            deaths.append(await process.wait())
        finally:
            if process.returncode is None:
                process.kill()
                await process.wait()


async def crash_at(point: str, client, address: str, folder: Path) -> tuple[list[str], str, list[int]]:
    deaths: list[int] = []
    supervisor = asyncio.create_task(
        keep_alive([sys.executable, str(WORKER), address, str(folder), point, client.namespace], deaths)
    )
    try:
        sessions = Sessions(client, TempoConfig(app=point, pass_timeout=3))
        await sessions.send_input(point, "input.order.details", order())
        while True:  # the charge is made and its answer known
            await asyncio.sleep(0.3)
            try:
                found = (await sessions.state(point))["instances"].values()
            except (SessionNotFoundError, RPCError):
                continue  # not started yet, or the question reached a worker as it died
            if any(e["kind"] in ("completed", "pending") for i in found for e in i["evidence"]):
                break
        await sessions.send_input(point, "input.order.details", order(status="cancelled"))
        result = await client.get_workflow_handle(point).result()
    finally:
        supervisor.cancel()
        await asyncio.gather(supervisor, return_exceptions=True)
    return (folder / "ledger").read_text().split(), result["goal"], deaths


@pytest.mark.real_server
def test_killed_workers_never_repeat_or_lose_an_effect(tmp_path):
    async def scenario():
        async with real_server() as client:
            address = client.service_client.config.target_host
            for point in CRASH_POINTS:
                (tmp_path / point).mkdir()
            runs = [crash_at(point, client, address, tmp_path / point) for point in CRASH_POINTS]
            return await asyncio.wait_for(asyncio.gather(*runs), 100)

    for point, (ledger, goal, deaths) in zip(CRASH_POINTS, asyncio.run(scenario()), strict=True):
        assert deaths == [-signal.SIGKILL], point
        assert goal == "goal.order.cancelled", point
        last = "cancel" if point.startswith("cancel") else "refund"
        assert sorted(set(ledger)) == sorted(["charge", last]), point
        assert ledger.count("charge") == 1, point
        assert ledger.count(last) == 1 or point == "cancel-after", (point, ledger)  # repeating a cancel is harmless


@scenario
def test_payment_the_restored_state_never_heard_of_is_refunded_before_a_new_one():
    # the backup is older than the change to 7; its payment exists only at the provider
    world = World().order(0, amount=5).run(50)
    backup, events = world.loop.carried(), len(world.log)
    world.order(100, amount=7).run(1000)
    world.log = world.log[:events]  # the source replaced 7 by 9 and no longer has it
    world.restore(backup, events).order(1001, amount=9).run(2000)
    world.compare().run(3000)
    world.frozen = False
    world.at(3000, {"kind": "check"})
    world = delivered(world)
    (standing,) = world.standing("charge")
    assert world.state["instances"][standing]["params"] == {"amount": 9}
    return world


@scenario
def test_webhook_of_a_lost_payment_takes_it_up_again():
    world = World().order(0, amount=5).run(50)
    lost = "s.x1.app.charge.o.2-0000abcd"
    world.effects[lost] = {"type": "task.app.charge", "item": "o", "state": "completed"}
    event = {"kind": "outcome", "op": "reply", "instance": lost, "status": "completed", "external_id": "p2"}
    world.at(100, {**event, "output": {"receipt": "p2"}}).run(1000)
    assert lost in world.undone
    world.order(1000, amount=6)  # the next generation does not reuse the number
    return delivered(world)


def test_events_are_replayed_in_order_and_only_once():
    async def scenario():
        provider = PaymentProvider()
        async with running(provider) as (env, sessions):
            events = [
                {"session": name, "name": "input.order.details", "value": order(amount), "event_id": f"e{amount}"}
                for name in ("o1", "o2")
                for amount in (100, 200, 300)
            ]
            assert await sessions.replay(events) == {"delivered": 6, "problems": []}
            assert await sessions.replay(events[:3]) == {"delivered": 3, "problems": []}
            for name in ("o1", "o2"):
                state = await sessions.state(name)
                assert state["facts"]["input.order.details"]["value"]["amount_minor"] == 300
                assert state["facts"]["input.order.details"]["version"] == 3
            await env.client.get_workflow_handle("o1").terminate()
            found = await sessions.replay(events[:3])
            assert found["problems"][0]["problem"] == "SessionClosedError"

    asyncio.run(scenario())


@pytest.mark.real_server
def test_lost_payment_is_found_by_the_list_and_refunded_on_a_real_server():
    async def scenario():
        provider = PaymentProvider()
        connectors = {"task.payment.charge": provider, "task.approval.review": ApprovalDesk()}
        activities = Activities(Processor(CATALOG, ENGINE), connectors, SECRET)
        async with real_server() as client, worker(client, activities, CONFIG, versioned=False):
            sessions = Sessions(client, CONFIG)
            await sessions.send_input("o1", "input.order.details", order(), event_id="open")
            lost, stranger = key("o1", "open", 4, amount_minor=77), key("o9", "gone", amount_minor=5)
            for name in (lost, stranger, "made by hand"):
                params = {"amount_minor": 77}
                await provider.submit(Context(name.split(".")[0], name, name, params))
                provider.pay(name)
            await asyncio.sleep(1)
            found = await sessions.compare(connectors, CATALOG, 0)
            assert found["foreign_keys"] == ["made by hand"]
            assert found["types_without_list"] == ["task.approval.review"]
            assert {d["instance"] for f in found["found"] for d in f["differences"]} == {lost, stranger}
            for _ in range(100):
                if provider.refunds:
                    break
                await asyncio.sleep(0.1)
            assert list(provider.refunds) == [f"{lost}.undo"]
            held = await sessions.state("o9.late")  # nobody knows this session any more: a person decides
            assert stranger in held["issues"]["issue.engine.ingest"]

    asyncio.run(asyncio.wait_for(scenario(), 60))
