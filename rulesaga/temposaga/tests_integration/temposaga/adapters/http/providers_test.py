"""Webhooks of each provider, end to end on a Temporal server: signature, reference, signal, session state."""

import asyncio
import time
from contextlib import asynccontextmanager, suppress

import httpx
import pytest
from fastapi import FastAPI
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk

from providers import PARTIES, Party, Stripe
from support import CATALOG, CONFIG, ENGINE, SECRET, order, real_server
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.inbound import Replies
from temposaga.adapters.temporal.runtime import SessionNotFoundError, Sessions, worker
from temposaga.app.evaluation.processor import Processor

pytestmark = pytest.mark.real_server
TASK = "task.payment.charge"


@asynccontextmanager
async def serving(party: Party):
    connectors = {TASK: party, "task.approval.review": ApprovalDesk()}
    activities = Activities(Processor(CATALOG, ENGINE), connectors, SECRET)
    async with real_server() as client, worker(client, activities, CONFIG, versioned=False):
        sessions = Sessions(client, CONFIG)
        app = FastAPI()
        app.include_router(party.router(Replies(sessions, SECRET)))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://a") as api:

            async def send(delivery, path: str = type(party).__name__.lower()) -> httpx.Response:
                headers, body = delivery
                return await api.post(f"/webhooks/{path}", content=body, headers=headers)

            yield client, sessions, send


async def until(read, ok):
    found = None
    for _ in range(150):
        with suppress(SessionNotFoundError):  # not there until its first pass ended
            found = await read()
        if found is not None and ok(found):
            return found
        await asyncio.sleep(0.1)
    raise AssertionError(found)


def charge(state):
    return next((i for i in state["instances"].values() if i["type"] == TASK), None)


def seen(state, kind: str) -> bool:
    return (found := charge(state)) is not None and kind in [e["kind"] for e in found["evidence"]]


async def opened(sessions: Sessions, session_id: str) -> str:
    await sessions.send_input(session_id, "input.order.details", order())
    state = await until(lambda: sessions.state(session_id), lambda s: seen(s, "pending"))
    return charge(state)["id"]


@pytest.mark.parametrize("kind", PARTIES)
def test_payment_and_refund_reach_the_session_that_asked(kind):
    async def scenario():
        party = kind()
        async with serving(party) as (_, sessions, send):
            key, other = await opened(sessions, "ord-1"), await opened(sessions, "ord-2")
            assert len(party.sent[key]["idempotency_key"]) <= party.key_limit
            assert party.sent[key]["idempotency_key"] != party.sent[other]["idempotency_key"]

            assert (await send(party.deliver("declined", key))).status_code == 200
            paid = party.deliver("paid", key, 2)
            answers = [await send(paid), await send(paid)]
            assert [a.status_code for a in answers] == [200, 200]
            if ack := getattr(party, "ack", None):
                assert answers[0].text == ack
            state = await until(lambda: sessions.state("ord-1"), lambda s: seen(s, "completed"))
            assert charge(state)["anomalies"] == []
            assert [e["kind"] for e in charge(state)["evidence"]].count("completed") == 1
            assert not seen(await sessions.state("ord-2"), "completed")

            await sessions.send_input("ord-1", "input.order.details", order(status="cancelled"))
            await until(lambda: sessions.state("ord-1"), lambda s: seen(s, "undo_pending"))
            refund = f"{key}.undo"
            assert party.sent[refund]["idempotency_key"] != party.sent[key]["idempotency_key"]
            assert (await send(party.deliver("refunded", refund))).status_code == 200
            state = await until(lambda: sessions.state("ord-1"), lambda s: seen(s, "undo_completed"))
            assert charge(state)["anomalies"] == []

    asyncio.run(asyncio.wait_for(scenario(), 120))


@pytest.mark.parametrize("kind", PARTIES)
def test_dashboard_refund_is_found_and_a_foreign_event_is_held(kind):
    async def scenario():
        party = kind()
        async with serving(party) as (client, sessions, send):
            key = await opened(sessions, "ord-1")
            await send(party.deliver("paid", key))
            await until(lambda: sessions.state("ord-1"), lambda s: seen(s, "completed"))
            assert (await send(party.deliver("dashboard_refund", key))).status_code == 200
            state = await until(lambda: sessions.state("ord-1"), lambda s: seen(s, "undo_completed"))
            assert [a["kind"] for a in charge(state)["anomalies"]] == ["undone_while_wanted"]

            assert (await send(party.deliver("foreign", "none"))).status_code == 200
            held = f"unmatched-payment-charge-{time.strftime('%Y%m%d', time.gmtime())}"
            state = await until(lambda: sessions.state(held), lambda s: bool(s["issues"]))
            (item,) = state["issues"]["issue.engine.ingest"]
            # an operator closes it, and the session that held it ends
            await sessions.send(held, {"kind": "resolve", "instance": item, "actor": "ana"})
            await asyncio.wait_for(client.get_workflow_handle(held).result(), 30)
            # the next one of the day is held again
            assert (await send(party.deliver("foreign", "none", 2))).status_code == 200
            await until(lambda: sessions.state(held), lambda s: bool(s["issues"]))

    asyncio.run(asyncio.wait_for(scenario(), 120))


def test_a_partial_dashboard_refund_is_not_recorded_as_a_full_undo():
    async def scenario():
        party = Stripe()
        async with serving(party) as (_, sessions, send):
            key = await opened(sessions, "ord-1")
            await send(party.deliver("paid", key))
            await until(lambda: sessions.state("ord-1"), lambda s: seen(s, "completed"))
            assert (await send(party.deliver("partial_refund", key))).status_code == 200
            state = await until(lambda: sessions.state("ord-1"), lambda s: seen(s, "undo_partial"))
            assert not seen(state, "undo_completed")
            assert [a["kind"] for a in charge(state)["anomalies"]] == ["undone_while_wanted"]

    asyncio.run(asyncio.wait_for(scenario(), 120))


@pytest.mark.parametrize("kind", PARTIES)
def test_altered_messages_and_unknown_routes_change_nothing(kind):
    async def scenario():
        party = kind()
        async with serving(party) as (_, sessions, send):
            key = await opened(sessions, "ord-1")
            headers, body = party.deliver("paid", key)
            altered = body.replace(b"EUR", b"USD") if b"EUR" in body else body + b" "
            assert (await send((headers, altered))).status_code == 401
            # a genuine message of the provider with a reference that was changed
            party.sent[key] = {**party.sent[key], "reference": party.sent[key]["reference"][:-1] + "!"}
            party.sent[key]["metadata"] = {"reference0": party.sent[key]["reference"]}
            assert (await send(party.deliver("paid", key, 2))).status_code == 401
            assert (await send(party.deliver("paid", key), "nobody")).status_code == 404
            assert (await send((headers, b"x" * 1_000_001))).status_code == 413
            assert not seen(await sessions.state("ord-1"), "completed")

    asyncio.run(asyncio.wait_for(scenario(), 120))


def test_message_after_the_case_closed_goes_to_its_late_session():
    async def scenario():
        party = Stripe()
        async with serving(party) as (client, sessions, send):
            key = await opened(sessions, "ord-1")
            await send(party.deliver("paid", key))
            await until(lambda: sessions.state("ord-1"), lambda s: seen(s, "completed"))
            await sessions.send_input("ord-1", "input.order.delivery", {"order_id": "o1"})
            await asyncio.wait_for(client.get_workflow_handle("ord-1").result(), 90)
            assert (await send(party.deliver("dashboard_refund", key))).status_code == 200
            await until(lambda: sessions.state("ord-1.late"), lambda s: bool(s["issues"]))

    asyncio.run(asyncio.wait_for(scenario(), 150))
