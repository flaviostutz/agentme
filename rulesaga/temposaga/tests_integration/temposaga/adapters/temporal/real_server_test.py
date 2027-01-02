"""What needs a Temporal server that lists workflows: run by `make test-integration`."""

import asyncio
import json

import pytest
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider

from support import CATALOG, CONFIG, ENGINE, SECRET, order, real_server
from temposaga.adapters.cli.__main__ import parser, run_session
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.runtime import Sessions, worker
from temposaga.app.evaluation.monitor import summary
from temposaga.app.evaluation.processor import Processor


@pytest.mark.real_server
def test_running_sessions_are_listed_on_a_real_server():
    # the time-skipping server cannot list workflows; the development server can
    async def scenario():
        connectors = {"task.payment.charge": PaymentProvider(), "task.approval.review": ApprovalDesk()}
        activities = Activities(Processor(CATALOG, ENGINE), connectors, SECRET)
        async with real_server() as client, worker(client, activities, CONFIG, versioned=False):
            sessions = Sessions(client, CONFIG)
            await sessions.send_input("o1", "input.order.details", order(), event_id="open")
            for _ in range(100):
                listed = await sessions.read(lambda state: summary(state, CATALOG, 0))
                if listed and listed[0]["pending"]:
                    break
                await asyncio.sleep(0.1)
            assert [(s["session_id"], s["pending"]) for s in listed] == [("o1", ["task.payment.charge"])]

    asyncio.run(scenario())


@pytest.mark.real_server
def test_open_sessions_are_replayed_and_checked_from_the_command_line(tmp_path, capsys, monkeypatch):
    async def scenario():
        connectors = {"task.payment.charge": PaymentProvider(), "task.approval.review": ApprovalDesk()}
        async with real_server() as client:
            sessions = Sessions(client, CONFIG)
            address = client.service_client.config.target_host

            async def command(*words):
                capsys.readouterr()
                args = [
                    *words,
                    "--catalog",
                    "order_payment.models:MODELS",
                    "--address",
                    address,
                    "--namespace",
                    client.namespace,
                    "--app",
                    CONFIG.app,
                ]
                await run_session(parser().parse_args(args))
                return json.loads(capsys.readouterr().out)

            async with worker(
                client, Activities(Processor(CATALOG, ENGINE), connectors, SECRET), CONFIG, versioned=False
            ):
                for number in range(3):
                    await sessions.send_input(f"s{number}", "input.order.details", order())
                for _ in range(100):
                    listed = await sessions.read(lambda state: summary(state, CATALOG, 0))
                    if [s["pending"] for s in listed] == [["task.payment.charge"]] * 3:
                        break
                    await asyncio.sleep(0.1)
                again = tmp_path / "events.json"
                sent = {"session": "s0", "name": "input.order.details", "value": order(), "event_id": "replayed"}
                again.write_text(json.dumps([sent]))
                assert await command("replay", "--events", str(again)) == {"delivered": 1, "problems": []}
            frozen = Activities(Processor(CATALOG, ENGINE), connectors, SECRET, frozen=True)
            async with worker(client, frozen, CONFIG, versioned=False):
                found = await command("reconcile", "--wait", "3")
                assert found == {"asked": 3, "not_frozen": 0, "unchecked": []}
                (tmp_path / "parties.py").write_text(
                    "from order_payment.payment.adapters.connectors.stripe import PaymentProvider\n"
                    "def connectors():\n    return {'task.payment.charge': PaymentProvider()}\n"
                )
                monkeypatch.chdir(tmp_path)
                found = await command("reconcile", "--wait", "1", "--connectors", "parties:connectors")
                assert found["compared"]["effects"] == 0

    asyncio.run(scenario())
