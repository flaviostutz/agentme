"""Hostile requests and floods that once broke a session, against a server that enforces the limits."""

import asyncio
import json
import uuid
from contextlib import asynccontextmanager

import httpx
import pytest
from fastapi import APIRouter, FastAPI, Request
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider
from temporalio.client import WorkflowExecutionStatus

from operations_support import operating, pending, placed, until
from scenarios import patiently
from support import CATALOG, CONFIG, ENGINE, SECRET, real_server
from temposaga.adapters.http.router import create_router, read_body, webhook_router
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.inbound import Replies
from temposaga.adapters.temporal.operations import Operations
from temposaga.adapters.temporal.runtime import Sessions, worker
from temposaga.app.evaluation.processor import Processor
from temposaga.app.saga.contract import ExecutionResult, Status, make_reference

pytestmark = pytest.mark.real_server

BIG = 390_000
LONE = "\ud800"  # half a character: it cannot be written as UTF-8
JSON = {"content-type": "application/json"}


def large(session_id: str, amount: int, status: str = "open") -> dict:
    return {**placed(session_id, amount, status), "note": "n" * BIG}


def relay(replies: Replies) -> APIRouter:
    """A route that takes whatever its party says: the limits of the session are what is attacked."""
    router = webhook_router()

    @router.post("/webhooks/relay")
    async def take(request: Request) -> None:
        told = json.loads(await read_body(request))
        result = ExecutionResult(Status.PENDING, told.get("external_id"), told.get("output"), detail=told.get("detail"))
        await replies.signal("task.payment.charge", told["reference"], str(uuid.uuid4()), result)

    return router


async def alive(client, sessions: Sessions, session_id: str) -> dict:
    """The state of a session that the server still runs and can still read."""
    handle = client.get_workflow_handle(session_id)
    assert (await handle.describe()).status is WorkflowExecutionStatus.RUNNING
    async for event in handle.fetch_history_events():
        assert not event.HasField("workflow_task_failed_event_attributes"), "the session cannot go on"
    state = await sessions.state(session_id)
    assert len(json.dumps(state)) < 1_400_000
    return state


@asynccontextmanager
async def server(**connectors):
    async with real_server() as client:
        payment = PaymentProvider()
        desks = {"task.payment.charge": payment, "task.approval.review": ApprovalDesk(), **connectors}
        yield client, Activities(Processor(CATALOG, ENGINE), desks, SECRET), Sessions(client, CONFIG)


def test_burst_of_large_inputs_while_workers_are_down_is_refused_and_later_delivered():
    async def scenario():
        async with server() as (client, activities, sessions):
            refused = []

            async def one(number: int) -> None:
                value = large("burst", 1000 + number)
                send = lambda: sessions.send_input("burst", "input.order.details", value, sequence=number)  # noqa: E731
                refused.append(await patiently(send))

            sources = asyncio.gather(*(one(number) for number in range(40)))
            await asyncio.sleep(5)
            assert not sources.done(), "the session takes only so much while no worker runs"
            async with worker(client, activities, CONFIG, versioned=False):
                await asyncio.wait_for(sources, 120)
                await patiently(
                    lambda: sessions.send_input(
                        "burst", "input.order.details", placed("burst", status="cancelled"), event_id="last"
                    )
                )
                await sessions._processed("burst", "last", 90)  # noqa: SLF001
                state = await alive(client, sessions, "burst")
            assert sum(refused) > 0
            assert state["goal"] == "goal.order.cancelled"

    asyncio.run(asyncio.wait_for(scenario(), 240))


def test_flood_of_large_inputs_from_many_senders_does_not_end_the_session():
    async def scenario():
        async with server() as (client, activities, sessions), worker(client, activities, CONFIG, versioned=False):

            async def one(number: int) -> None:
                await patiently(lambda: sessions.send_input("two", "input.order.details", large("two", 1000 + number)))
                delivery = {"order_id": "other", "note": "m" * BIG, "number": number}
                await patiently(lambda: sessions.send_input("two", "input.order.delivery", delivery))

            await asyncio.gather(*(one(number) for number in range(16)))
            await patiently(
                lambda: sessions.send_input("two", "input.order.details", placed("two", 7), event_id="last")
            )
            await sessions._processed("two", "last", 120)  # noqa: SLF001
            await alive(client, sessions, "two")

    asyncio.run(asyncio.wait_for(scenario(), 240))


def test_flood_of_many_small_inputs_to_a_large_session_does_not_end_it():
    async def scenario():
        async with server() as (client, activities, sessions):
            async with worker(client, activities, CONFIG, versioned=False):
                await patiently(lambda: sessions.send_input("s", "input.order.details", large("s", 1)))
                delivery = {"order_id": "other", "note": "m" * BIG}
                await patiently(lambda: sessions.send_input("s", "input.order.delivery", delivery))
                await sessions.send_input("s", "input.order.delivery", {"order_id": "other"}, event_id="ready")
                await sessions._processed("s", "ready", 60)  # noqa: SLF001
            refused = []

            async def source() -> None:
                for number in range(800):
                    value = {"order_id": "other", "note": "s" * 15_500, "number": number}
                    send = lambda value=value: sessions.send_input("s", "input.order.delivery", value)  # noqa: E731
                    refused.append(await patiently(send))

            sending = asyncio.ensure_future(source())
            await asyncio.sleep(20)
            async with worker(client, activities, CONFIG, versioned=False):
                await asyncio.wait_for(sending, 180)
                await patiently(
                    lambda: sessions.send_input("s", "input.order.details", placed("s", 7), event_id="last")
                )
                await sessions._processed("s", "last", 120)  # noqa: SLF001
                await alive(client, sessions, "s")
            assert sum(refused) > 0

    asyncio.run(asyncio.wait_for(scenario(), 400))


def test_hostile_replies_and_operator_fields_leave_the_session_readable_and_working():
    async def scenario():
        async with operating() as (operations, provider):

            async def actor() -> str:
                return "eve"

            app = FastAPI()
            app.include_router(create_router(Operations(operations.client, CATALOG, CONFIG, inputs=()), actor))
            app.include_router(relay(Replies(operations.sessions, SECRET)))
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://a") as api:
                await operations.send_input("a1", "input.order.details", placed("a1"))
                await pending(operations, "a1")
                (key,) = provider.charges

                async def report(**extra) -> int:
                    raw = json.dumps({"reference": make_reference(SECRET, key), **extra}).encode()
                    return (await api.post("/webhooks/relay", content=raw)).status_code

                for number in range(12):
                    assert await report(external_id=f"{number}{'r' * BIG}") == 200
                assert await report(detail=LONE) == 200
                assert await report(external_id=LONE, output={"n": float("nan"), "s": LONE}) == 200

                async def act(body: dict) -> int:
                    return (await api.post("/sessions/a1/actions", content=json.dumps(body), headers=JSON)).status_code

                for body in (
                    {"kind": "note", "text": "x", "evidence": "E" * BIG},
                    {"kind": "note", "text": LONE},
                    {"kind": "resolve", "instance": "i" * BIG},
                    {"kind": "untag", "tags": ["t"] * 10_000},
                ):
                    assert await act(body) == 422, body["kind"]
                for _ in range(8):
                    assert await act({"kind": "note", "text": "t" * BIG}) in (200, 429)
                value = {"name": "input.order.details", "value": placed("a2")}
                assert (await api.post("/sessions/a2%0A/inputs", json=value)).status_code == 422
                value["value"]["order_id"] = LONE
                sent = await api.post("/sessions/a2/inputs", content=json.dumps(value), headers=JSON)
                assert sent.status_code == 422
                stop = json.dumps({"task": "task.payment.charge", "reason": LONE})
                assert (await api.post("/stops", content=stop, headers=JSON)).status_code == 422
                assert (await api.get("/stops")).status_code == 200

                async def noted():
                    state = await operations.sessions.state("a1")
                    return state if state["issues"] and "reference_cut" in json.dumps(state) else None

                await until(noted)
                await alive(operations.client, operations.sessions, "a1")
                for path in ("/sessions/a1", "/sessions/a1/history"):
                    assert (await api.get(path)).status_code == 200, path
                assert len(provider.charges) == 1

    asyncio.run(asyncio.wait_for(scenario(), 180))
