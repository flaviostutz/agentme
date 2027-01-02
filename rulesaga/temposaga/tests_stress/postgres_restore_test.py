"""Recovery drill: the database of Temporal is restored from a backup, as `make test-stress-postgres` runs it.

Everything after the backup is gone from Temporal and still true at the payment provider.
"""

import asyncio
import os
import subprocess
from pathlib import Path

import pytest
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider
from temporalio.client import Client

from support import CATALOG, CONFIG, ENGINE, SECRET, key, new_namespace, order
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.runtime import Sessions, worker
from temposaga.app.evaluation.processor import Processor

COMPOSE = ["docker", "compose", "-f", str(Path(__file__).parent / "postgres" / "compose.yaml")]
DATABASES = ("temporal", "temporal_visibility")


def compose(*words: str) -> None:
    subprocess.run([*COMPOSE, *words], check=True, capture_output=True, timeout=120)


def in_postgres(command: str) -> None:
    compose("exec", "-T", "postgres", "sh", "-ec", command)


def backup() -> None:
    for name in DATABASES:
        in_postgres(f"pg_dump -U temporal -Fc -f /tmp/{name}.dump {name}")


def restore() -> None:
    compose("stop", "temporal")
    for name in DATABASES:
        in_postgres(f"dropdb -U temporal --force {name}; createdb -U temporal {name}")
        in_postgres(f"pg_restore -U temporal -d {name} /tmp/{name}.dump")
    compose("up", "-d", "--wait", "temporal")


async def until(condition, seconds: float = 60) -> None:
    for _ in range(int(seconds * 10)):
        if await condition():
            return
        await asyncio.sleep(0.1)
    msg = "the condition never became true"
    raise AssertionError(msg)


@pytest.mark.real_server
@pytest.mark.skipif("TEMPORAL_ADDRESS" not in os.environ, reason="run it with make test-stress-postgres")
def test_restored_database_does_not_charge_twice_and_refunds_what_it_forgot():
    provider = PaymentProvider()
    connectors = {"task.payment.charge": provider, "task.approval.review": ApprovalDesk()}
    processor = Processor(CATALOG, ENGINE)

    def activities(*, frozen: bool = False) -> Activities:
        return Activities(processor, connectors, SECRET, frozen=frozen)

    async def scenario():
        address = os.environ["TEMPORAL_ADDRESS"]
        client = await new_namespace(address)
        sessions = Sessions(client, CONFIG)
        events = [
            {"session": "o1", "name": "input.order.details", "value": order(n), "event_id": f"e{n}"} for n in (100, 70)
        ]
        first, second = key("o1", "e100", amount_minor=100), key("o1", "e100", 2, amount_minor=70)

        async def charged(name: str) -> bool:
            return name in provider.charges

        async with worker(client, activities(), CONFIG, versioned=False):
            await sessions.send_input("o1", "input.order.details", order(100), event_id="e100")
            await until(lambda: charged(first))
            await asyncio.sleep(1)
        backup()
        async with worker(
            client, activities(), CONFIG, versioned=False
        ):  # after the backup: a new amount, so a second payment
            await sessions.send_input("o1", "input.order.details", order(70), event_id="e70")
            await until(lambda: charged(second))
            provider.pay(second)
            await asyncio.sleep(1)
        restore()

        client = await Client.connect(address, namespace=client.namespace)
        sessions = Sessions(client, CONFIG)
        async with worker(client, activities(frozen=True), CONFIG, versioned=False):
            assert list((await sessions.state("o1"))["instances"]) == [first]  # the second one is forgotten
            compared = await sessions.compare(connectors, CATALOG, 0)
            assert [d["instance"] for f in compared["found"] for d in f["differences"]] == [second]
            assert await sessions.replay(events) == {"delivered": 2, "problems": []}
            assert len(provider.charges) == 2
            assert not provider.refunds

        async with worker(client, activities(), CONFIG, versioned=False):
            await sessions.send("o1", {"kind": "check"})

            async def settled() -> bool:
                return f"{second}.undo" in provider.refunds and len(provider.charges) == 3

            await until(settled, 120)
            standing = [k for k, c in provider.charges.items() if c["state"] != "cancelled"]
            assert len([k for k in standing if f"{k}.undo" not in provider.refunds]) == 1

    asyncio.run(asyncio.wait_for(scenario(), 240))
