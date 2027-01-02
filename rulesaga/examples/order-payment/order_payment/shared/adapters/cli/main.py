"""Run the order payment case on an in-process Temporal test server (time is skipped, not waited)."""

import asyncio
from pathlib import Path
from typing import Any

from temporalio.testing import WorkflowEnvironment

from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.models import MODELS
from order_payment.payment.adapters.connectors.stripe import PaymentProvider
from regosaga import load_data
from temposaga.adapters.connectors.rules import RegoEngine
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.config import TempoConfig
from temposaga.adapters.temporal.runtime import Sessions, worker
from temposaga.app.evaluation.processor import Processor

RULES = Path(__file__).parents[3]  # the application folder holds the rules of every aggregate
# here in an adapters folder it is not part of the build: a change reaches open sessions with the next deploy
TEMPO = TempoConfig(app="orders")


def connectors() -> dict[str, Any]:
    """Connector of each task type, each from the aggregate that owns it."""
    return {"task.payment.charge": PaymentProvider(), "task.approval.review": ApprovalDesk()}


def order(order_id: str, amount_minor: int, status: str = "open") -> dict[str, object]:
    return {"order_id": order_id, "amount_minor": amount_minor, "status": status}


async def main() -> None:
    found = connectors()
    provider, desk = found["task.payment.charge"], found["task.approval.review"]
    activities = Activities(
        Processor(MODELS, RegoEngine(RULES, data=load_data(RULES))), found, secret="example-only-secret-replace-in-real-use"
    )
    # the test server has no Worker Versioning, so this runs unversioned: STAGE must be sbx, dev or tst
    async with (
        await WorkflowEnvironment.start_time_skipping() as env,
        worker(env.client, activities, TEMPO, search_attributes=False, versioned=False),
    ):
        sessions = Sessions(env.client, TEMPO, search_attributes=False)

        # a small order is paid and delivered
        await sessions.send_input("order-1", "input.order.details", order("order-1", 4_000))
        await env.sleep(5)
        provider.pay(next(iter(provider.charges)))
        await env.sleep(120)
        await sessions.send_input("order-1", "input.order.delivery", {"order_id": "order-1"})
        print("order-1:", (await env.client.get_workflow_handle("order-1").result())["goal"])

        # a large order needs approval, is paid, then cancelled: the payment is refunded
        await sessions.send_input("order-2", "input.order.details", order("order-2", 90_000))
        await env.sleep(5)
        desk.decide(next(iter(desk.tasks)), "approved", "a.manager")
        await env.sleep(700)
        provider.pay(next(key for key in provider.charges if key.startswith("order-2.")))
        await env.sleep(120)
        await sessions.send_input("order-2", "input.order.details", order("order-2", 90_000, "cancelled"))
        await env.sleep(120)  # the session stays open for late replies before it completes
        print("order-2:", (await env.client.get_workflow_handle("order-2").result())["goal"])

        print(f"charges: {len(provider.charges)}, refunds: {len(provider.refunds)}")
        if len(provider.charges) != 2 or len(provider.refunds) != 1:
            msg = "unexpected result"
            raise SystemExit(msg)


if __name__ == "__main__":
    asyncio.run(main())
