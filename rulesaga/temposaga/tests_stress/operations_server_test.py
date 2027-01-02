"""Operations under load and failure on a real server: releases, restarts and racing commands."""

import asyncio
import os
import random

import pytest
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider

from operations_support import operating, pending, placed, searched, until
from support import CATALOG, CONFIG, ENGINE, SECRET, real_server
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.control import control_id
from temposaga.adapters.temporal.operations import Operations
from temposaga.adapters.temporal.runtime import worker
from temposaga.app.evaluation.processor import Processor

pytestmark = pytest.mark.real_server
CONTROL = control_id(CONFIG.sessions_queue)


class Counting(PaymentProvider):
    """Remembers when each request arrived, repeated ones included."""

    def __init__(self) -> None:
        super().__init__()
        self.requests: list[tuple[float, str]] = []

    async def submit(self, ctx):
        self.requests.append((asyncio.get_running_loop().time(), ctx.key))
        return await super().submit(ctx)


async def send_all(operations, ids, tags=None):
    slots = asyncio.Semaphore(50)

    async def one(name):
        async with slots:
            await operations.send_input(name, "input.order.details", placed(name), tags=tags)

    await asyncio.gather(*(one(name) for name in ids))


def test_many_held_sessions_release_at_the_set_rate_despite_new_events():
    # SR_HELD_SESSIONS=3000 takes about ten minutes on one development server
    count, rate = int(os.environ.get("SR_HELD_SESSIONS", "1000")), 3_000  # fifty a second

    async def scenario():
        async with operating(Counting()) as (operations, provider):
            await operations.stop("task.payment.charge", actor="ana", ops=["submit"])
            await asyncio.sleep(6)
            ids = [f"o{n}" for n in range(count)]
            await send_all(operations, ids)
            await searched(operations, ["held:task.payment.charge:submit"], count, timeout=900)
            assert provider.requests == []
            await operations.lift("task.payment.charge", actor="ana", rate=rate, ops=["submit"])
            started = asyncio.get_running_loop().time()
            # new events reach the held sessions while they wait for their turn
            noisy = random.Random(1).sample(ids, count // 5)  # noqa: S311
            await asyncio.gather(*(operations.act(name, "note", actor="ana", text="x") for name in noisy))

            async def released():
                return len({key for _, key in provider.requests}) == count

            await until(released, timeout=900)
            assert len(provider.requests) == count, "no request was sent twice"
            busiest = max(
                sum(1 for at, _ in provider.requests if start <= at < start + 4) for start in _starts(provider, started)
            )
            assert busiest <= 4 * rate / 60 * 1.5, "the rate holds in every window"

    asyncio.run(scenario())


def _starts(provider, started):
    return [started + n for n in range(int(max(at for at, _ in provider.requests) - started) + 1)]


def test_control_workflow_terminated_during_release_strands_no_session():
    async def scenario():
        async with operating(Counting()) as (operations, provider):
            await operations.stop("task.payment.charge", actor="ana", ops=["submit"])
            await asyncio.sleep(6)
            ids = [f"o{n}" for n in range(30)]
            await send_all(operations, ids)
            await searched(operations, ["held:task.payment.charge:submit"], 30)
            await operations.lift("task.payment.charge", actor="ana", rate=60, ops=["submit"])
            await asyncio.sleep(3)
            await operations.client.get_workflow_handle(CONTROL).terminate()
            assert 0 < len(provider.charges) < 30
            await asyncio.sleep(6)
            # without the control workflow a held session goes on at its next look: any event, or within an hour
            await asyncio.gather(*(operations.act(name, "note", actor="ana", text="x") for name in ids))

            async def all_sent():
                return len(provider.charges) == 30

            await until(all_sent)
            assert len(provider.requests) == 30

    asyncio.run(scenario())


def test_workers_restarted_during_pause_release_and_bulk_repeat_no_effect():
    async def scenario():
        provider = Counting()

        def activities():
            connectors = {"task.payment.charge": provider, "task.approval.review": ApprovalDesk()}
            return Activities(Processor(CATALOG, ENGINE), connectors, SECRET)

        async with real_server() as client:
            operations = Operations(client, CATALOG, CONFIG, inputs=())
            ids = [f"o{n}" for n in range(40)]
            async with worker(client, activities(), CONFIG, versioned=False):
                await operations.stop("task.payment.charge", actor="ana", ops=["submit"])
                await asyncio.sleep(6)
                await send_all(operations, ids, tags={"batch": "a"})
                await searched(operations, ["held:task.payment.charge:submit"], 40)
                await operations.lift("task.payment.charge", actor="ana", rate=600, ops=["submit"])
                await asyncio.sleep(1)
                bulk = asyncio.create_task(
                    operations.bulk("pause", actor="ana", confirm_count=40, labels=["tag.batch:a"])
                )
                await asyncio.sleep(0.2)
            done = await bulk  # signals are kept while no worker runs
            assert len(done["done"]) == 40
            async with worker(client, activities(), CONFIG, versioned=False):
                await searched(operations, ["status:paused"], 40)
                await operations.bulk("resume", actor="ana", confirm_count=40, labels=["tag.batch:a"])
            async with worker(client, activities(), CONFIG, versioned=False):

                async def all_sent():
                    return len(provider.charges) == 40

                await until(all_sent, timeout=120)
                assert len(provider.charges) == 40

    asyncio.run(scenario())


def test_bulk_pause_racing_single_resumes_leaves_each_session_in_its_last_commands_state():
    async def scenario():
        async with operating(Counting()) as (operations, _):
            ids = [f"o{n}" for n in range(30)]
            await send_all(operations, ids, tags={"batch": "a"})
            await searched(operations, ["tag.batch:a"], 30)
            await asyncio.gather(
                operations.bulk("pause", actor="ana", confirm_count=30, labels=["tag.batch:a"]),
                *(operations.act(name, "resume", actor="bo") for name in ids[::2]),
            )
            for name in ids:
                await operations.act(name, "note", actor="ana", text="end")

            async def settled():
                states = [await operations.sessions.state(name) for name in ids]
                return states if all(s["notes"] for s in states) else None

            for state in await until(settled):
                last = [a["kind"] for a in state["operator"] if a["kind"] in ("pause", "resume")][-1]
                assert bool(state["paused"]) == (last == "pause")

    asyncio.run(scenario())


def test_stop_stops_status_checks_and_lifting_brings_them_back():
    async def scenario():
        async with operating(Counting()) as (operations, provider):
            await operations.send_input("o1", "input.order.details", placed("o1"))
            await pending(operations, "o1")
            await operations.stop("task.payment.charge", actor="ana", ops=["poll"])
            await asyncio.sleep(6)
            await operations.act("o1", "retry", actor="ana")

            async def held():
                return (await operations.state("o1"))["held"]

            assert await until(held) == [{"type": "task.payment.charge", "op": "poll"}]
            await operations.lift("task.payment.charge", actor="ana", rate=600, ops=["poll"])

            async def free():
                state = await operations.state("o1")
                return not state["held"]

            await until(free)
            assert len(provider.requests) == 1

    asyncio.run(scenario())
