"""Concurrency: events, calls and passes that overlap or overtake each other."""

import asyncio
import dataclasses
import itertools
import random

import pytest
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider

from regosaga import INGEST_ISSUES
from scenarios import DAY, cancelled, delivered, ended, one_charge_per_item, scenario
from support import CATALOG, CONFIG, ENGINE, SECRET, UNBUILT, key, order, real_server, running
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.runtime import SessionClosedError, Sessions, worker
from temposaga.app.evaluation.processor import Processor
from temposaga.app.facts.catalog import Catalog
from world import World, shop_catalog


@scenario
def test_cancel_in_the_same_batch_sends_nothing():
    world = cancelled(World().order(0), at=0)
    assert world.calls == []
    return world


@scenario
def test_five_quick_amount_changes_leave_the_last_charge():
    world = World()
    for n in range(5):
        world.order(n, amount=100 + n)
    delivered(world)
    assert world.instance("charge", 5)["params"] == {"amount": 104}
    return world


@scenario
def test_input_changes_during_slow_calls():
    world = World()
    world.latency = 40
    return delivered(world.order(0, amount=1).order(20, amount=2).order(130, amount=3).order(170, amount=4))


@scenario
def test_payment_racing_the_cancel_is_refunded_without_an_operator():
    world = World().plan("charge", "submit", "pending").plan("charge", "cancel", "refused").order(0)
    return cancelled(world.webhook(101, "charge", "completed"), at=100)


@scenario
def test_webhook_arrives_while_the_request_is_running():
    world = World()
    world.latency = 30
    return delivered(world.order(0).at(45, lambda: world.webhook(46, "charge", "completed") and None))


@scenario
def test_late_payment_during_the_completing_pass_keeps_the_session_open():
    world = World().plan("charge", "submit", "pending").plan("charge", "cancel", "timeout")
    world.plan("charge", "compensate", "pending").order(0).order(100, "cancelled").run(130)
    world.pass_latency = 60
    world.webhook(260, "charge", "completed").webhook(5000, "charge", "completed", undo=True).run()
    return ended(world, "cancelled")


@scenario
def test_reopen_during_the_completing_pass_is_honoured():
    world = World().order(0).order(100, "cancelled").run(140)
    world.pass_latency = 5
    world.order(151, amount=70).operator(152, "reopen")
    world.pass_latency = 60
    return delivered(world, at=9000)


@scenario
def test_inputs_delivered_out_of_order_keep_the_newest():
    world = World().order(0, amount=1)
    world.input(100, "order", {"status": "open", "amount": 3}, sequence=3)
    world.input(110, "order", {"status": "open", "amount": 2}, sequence=2)
    delivered(world)
    assert world.state["facts"]["input.order.details"]["value"]["amount"] == 3
    return world


@scenario
def test_hanging_call_does_not_delay_the_cancel_of_another_task():
    world = World().plan("charge", "submit", "pending")
    world.latency = lambda call: 5000 if ".l2." in call["instance"] else 0
    world.order(0).order(50, lines={"l1": 1, "l2": 1})
    world.order(100, "cancelled").run(4000)
    assert len(world.calls) > 3
    assert max(at for at, op, _ in world.calls if op in ("cancel", "compensate")) < 200
    return ended(world.run(), "cancelled")


@scenario
def test_cancel_postponed_by_a_status_query_is_not_forgotten():
    # the query ends with an unchanged answer while the pass that wanted to cancel is still running
    for arrival in range(55, 75):
        world = World().plan("charge", "submit", "pending")
        world.latency, world.pass_latency = 5, 10
        world.order(0).order(120 + arrival, "cancelled").run(DAY)
        ended(world, "cancelled")
        assert "cancel" in world.ops("charge")
    return world


@scenario
def test_nothing_is_decided_about_a_task_while_its_call_runs():
    world = World()
    world.latency = 100
    world.order(0, lines={"a": 1}).order(10, lines={"a": 2}).order(20, lines={"a": 3}).order(30, "cancelled").run(90)
    assert world.ops("reserve") == ["submit"]
    return ended(world.run(), "cancelled")


@pytest.mark.parametrize("seed", range(200))
def test_random_cancels_during_status_queries(seed):
    rand = random.Random(seed)  # noqa: S311
    world = World(catalog=shop_catalog(charge={"poll_every": 5}, reserve={"poll_every": 5}))
    world.latency, world.pass_latency = lambda _: rand.choice([0, 1, 3, 8]), rand.choice([1, 4, 9])
    world.plan("reserve", "submit", *rand.choices(["ok", "pending"], k=2)).plan("charge", "submit", "pending")
    world.order(0)
    for _ in range(rand.randrange(4)):
        world.order(rand.randrange(200), amount=rand.randrange(3))
    ended(world.order(rand.randrange(200, 260), "cancelled").run(DAY), "cancelled").check()


def test_sessions_evaluated_at_the_same_time_do_not_mix():
    async def scenario():
        activities = Activities(Processor(CATALOG, ENGINE), dict.fromkeys(CATALOG.tasks, PaymentProvider()), SECRET)

        def event(n):
            return {"id": "e", "kind": "input", "name": "input.order.details", "value": order(n)}

        results = await asyncio.gather(*(activities.rules_eval(f"s{n}", None, [event(n)], 0, []) for n in range(200)))
        asked = [r["state"]["instances"][r["commands"][0]["instance"]] for r in results]
        assert [instance["params"]["amount_minor"] for instance in asked] == list(range(200))

    asyncio.run(scenario())


def test_payment_after_completion_is_one_issue_even_when_reported_many_times():
    async def scenario():
        provider = PaymentProvider()
        async with running(provider) as (env, sessions):
            await sessions.send_input("o1", "input.order.details", order(), event_id="open")
            await env.sleep(5)
            await sessions.send_input("o1", "input.order.details", order(status="cancelled"))
            await env.sleep(600)
            assert (await sessions.state("o1"))["completed"]
            assert not provider.refunds
            charge = key("o1", "open")
            provider.pay(charge)  # the cancelled payment goes through anyway
            reply = {
                "kind": "outcome",
                "op": "reply",
                "instance": charge,
                "status": "completed",
                "external_id": "pay-1",
            }
            reply["output"] = {"payment_id": "pay-1"}
            await asyncio.gather(*(sessions.send("o1", {**reply, "id": f"late{n}"}) for n in range(5)))
            await env.sleep(600)
            assert (await sessions.state("o1"))["completed"]
            kept = await sessions.state("o1.late")
            (reason,) = kept["issues"][INGEST_ISSUES].values()
            assert len(reason) == 1
            assert {f"late{n}" for n in range(5)} <= set(kept["seen"])
            assert not provider.refunds, "a person decides what happens to the money"
            with pytest.raises(SessionClosedError):
                await sessions.send_input("o1", "input.order.details", order())

    asyncio.run(scenario())


NEWS = {
    "change": lambda w: w.order(100, amount=7),
    "cancel": lambda w: w.order(100, "cancelled"),
    "paid": lambda w: w.webhook(100, "charge", "completed"),
    "failed": lambda w: w.fails(100, "charge"),
    "again": lambda w: w.webhook(100, "charge", "completed", external_id="second"),
    "resolve": lambda w: w.operator(100, "resolve", "charge"),
}


@pytest.mark.parametrize("names", itertools.permutations(NEWS, 4), ids="-".join)
def test_news_of_the_same_second_in_every_order(names):
    world = World().plan("charge", "submit", "pending").order(0).run(50)
    for name in names:
        NEWS[name](world)
    world.run(5000)
    for _ in range(3):  # whatever is left has an issue, and an operator can end it
        assert not world.violations
        for items in world.issues.values():
            for name, item in items.items():
                world.operator(world.now, "resolve", key=item.get("key", name))
        world.order(world.now, "cancelled").run(world.now + 5000)
    assert world.state["completed"], world.stuck
    one_charge_per_item(world)


def test_the_same_order_sent_by_many_clients_at_once_is_charged_once():
    async def scenario():
        provider = PaymentProvider()
        async with running(provider) as (env, sessions):
            send = sessions.send_input
            await asyncio.gather(*(send("o1", "input.order.details", order(), event_id=f"e{n % 5}") for n in range(40)))
            await env.sleep(30)
            state = await sessions.state("o1")
            assert len(state["seen"]) == 5
            assert len(provider.charges) == 1

    asyncio.run(scenario())


async def _until_seen(sessions, session_id, event_ids):
    while True:
        state = await sessions.state(session_id)
        if event_ids <= set(state["seen"]):
            return state
        await asyncio.sleep(0.2)


@pytest.mark.real_server
def test_late_payments_racing_on_a_real_server_are_kept_as_one_issue():
    fast = [dataclasses.replace(t, late_window=0, visibility_delay=0, poll_every=1) for t in CATALOG.tasks.values()]
    catalog = Catalog(list(CATALOG.facts.values()), fast, list(CATALOG.goals.values()), CATALOG.data_models)
    names = [f"o{n}" for n in range(10)]

    async def scenario():
        provider = PaymentProvider()
        connectors = {"task.payment.charge": provider, "task.approval.review": ApprovalDesk()}
        activities = Activities(Processor(catalog, UNBUILT), connectors, SECRET)
        async with real_server() as client, worker(client, activities, CONFIG, versioned=False):
            sessions = Sessions(client, CONFIG)

            async def end(name):
                await client.get_workflow_handle(name).result()

            for name in names:
                await sessions.send_input(name, "input.order.details", order(), event_id="open")
            for _ in range(100):
                await asyncio.sleep(0.1)
                if len(provider.charges) == len(names):
                    break
            await asyncio.sleep(2)
            for name in names:
                await sessions.send_input(name, "input.order.details", order(status="cancelled"))
            await asyncio.gather(*map(end, names))
            assert not provider.refunds

            for name in names:
                provider.pay(key(name, "open"))  # the cancelled payments go through anyway

            async def late(name, number):
                await asyncio.sleep(number * 0.01)
                paid = provider.charges[key(name, "open")]["id"]
                event = {
                    "id": f"late{number}",
                    "kind": "outcome",
                    "op": "reply",
                    "status": "completed",
                    "instance": key(name, "open"),
                    "external_id": paid,
                    "output": {"payment_id": paid},
                }
                await sessions.send(name, event)

            await asyncio.gather(*(late(name, number) for name in names for number in range(8)))
            for name in names:
                kept = await _until_seen(sessions, f"{name}.late", {f"late{n}" for n in range(8)})
                (reason,) = kept["issues"][INGEST_ISSUES].values()
                assert len(reason) == 1, "eight reports of one payment are one problem"
                assert (await sessions.state(name))["completed"]
            assert not provider.refunds, "a person decides what happens to the money"

    asyncio.run(asyncio.wait_for(scenario(), 90))
