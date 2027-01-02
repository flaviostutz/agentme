"""The example case with operations, on a server that lists workflows."""

import asyncio
from contextlib import asynccontextmanager

from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider

from support import CATALOG, CONFIG, ENGINE, SECRET, order, real_server
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.operations import Operations
from temposaga.adapters.temporal.runtime import worker
from temposaga.app.evaluation.processor import Processor


@asynccontextmanager
async def operating(provider=None):
    """A worker, the operations API over it and the payment provider."""
    provider = provider or PaymentProvider()
    activities = Activities(Processor(CATALOG, ENGINE),
                            {"task.payment.charge": provider, "task.approval.review": ApprovalDesk()},
                            SECRET)  # fmt: skip
    async with real_server() as client, worker(client, activities, CONFIG, versioned=False):
        yield Operations(client, CATALOG, CONFIG, inputs=ENGINE.inputs), provider


async def until(check, timeout: float = 60):  # noqa: ASYNC109
    """Wait for something to become true; searching shows a change a moment later."""
    end = asyncio.get_event_loop().time() + timeout
    while True:
        if found := await check():
            return found
        assert asyncio.get_event_loop().time() < end, "never happened"
        await asyncio.sleep(0.2)


async def searched(operations, labels, count: int, timeout: float = 60):  # noqa: ASYNC109
    async def check():
        return await operations.count(labels) == count

    await until(check, timeout)


async def pending(operations, session_id: str):
    """Wait until the session asked for its payment."""

    async def check():
        state = await operations.sessions._query(session_id)  # noqa: SLF001
        return state and any("submitted" in {e["kind"] for e in i["evidence"]} for i in state["instances"].values())

    await until(check)


def placed(order_id: str, amount: int = 1000, status: str = "open") -> dict:
    return {**order(amount, status), "order_id": order_id}
