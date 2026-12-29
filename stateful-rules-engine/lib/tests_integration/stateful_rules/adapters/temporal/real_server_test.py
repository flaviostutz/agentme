"""What needs a Temporal server that lists workflows: run by `make test-integration`."""

import asyncio
import json
import shutil

import pytest
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider

from stateful_rules.adapters.cli.__main__ import parser, run_session
from stateful_rules.adapters.rego.engine import write_manifest
from stateful_rules.adapters.temporal.activities import Activities
from stateful_rules.adapters.temporal.runtime import Sessions, worker
from stateful_rules.app.evaluation.processor import Processor
from support import CATALOG, ENGINE, RULES, SECRET, order, real_server


@pytest.mark.real_server
def test_running_sessions_are_listed_on_a_real_server():
    # the time-skipping server cannot list workflows; the development server can
    async def scenario():
        connectors = {"task.payment": PaymentProvider(), "task.approval": ApprovalDesk()}
        activities = Activities(Processor(CATALOG, ENGINE), connectors, SECRET)
        async with real_server() as client, worker(client, activities):
            sessions = Sessions(client)
            await sessions.send_input("o1", "input.order", order(), event_id="open")
            for _ in range(100):
                listed = await sessions.summaries(CATALOG, 0)
                if listed and listed[0]["pending"]:
                    break
                await asyncio.sleep(0.1)
            assert [(s["session_id"], s["pending"]) for s in listed] == [("o1", ["task.payment"])]

    asyncio.run(scenario())


@pytest.mark.real_server
def test_open_sessions_are_previewed_frozen_and_checked_from_the_command_line(tmp_path, capsys, monkeypatch):
    rules = tmp_path / "rules"
    shutil.copytree(RULES, rules)
    payment = rules / "payment" / "rules" / "collection.rego"
    payment.write_text(
        payment.read_text().replace(
            '"rule": "payment.charge_cleared_order",\n} if {',
            '"rule": "payment.charge_cleared_order",\n} if {\n\tfalse',
        )
    )
    write_manifest(rules, ENGINE.version + 1)

    async def scenario():
        connectors = {"task.payment": PaymentProvider(), "task.approval": ApprovalDesk()}
        async with real_server() as client:
            sessions = Sessions(client)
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
                ]
                await run_session(parser().parse_args(args))
                return json.loads(capsys.readouterr().out)

            async with worker(client, Activities(Processor(CATALOG, ENGINE), connectors, SECRET)):
                for number in range(3):
                    await sessions.send_input(f"s{number}", "input.order", order())
                for _ in range(100):
                    listed = await sessions.summaries(CATALOG, 0)
                    if [s["pending"] for s in listed] == [["task.payment"]] * 3:
                        break
                    await asyncio.sleep(0.1)
                found = await command("preview", "--rules", str(rules), "--details")
                assert found["actions"] == {"cancel task.payment": 3}
                assert (found["sessions"], found["sessions_changed"], len(found["details"])) == (3, 3, 3)
                ahead = await command("preview", "--rules", str(RULES), "--follow", "--hours", "0.5")
                assert ahead["if_all_accept"]["sessions"] == 3
                assert ahead["if_all_refuse"]["need_operator"] == 3
                again = tmp_path / "events.json"
                sent = {"session": "s0", "name": "input.order", "value": order(), "event_id": "replayed"}
                again.write_text(json.dumps([sent]))
                assert await command("replay", "--events", str(again)) == {"delivered": 1, "problems": []}
                same = await command("preview", "--rules", str(RULES))
                assert (same["sessions_changed"], same["problems"]) == (0, {})
            frozen = Activities(Processor(CATALOG, ENGINE), connectors, SECRET, frozen=True)
            async with worker(client, frozen):
                found = await command("reconcile", "--wait", "3")
                assert found == {"asked": 3, "not_frozen": 0, "unchecked": []}
                (tmp_path / "parties.py").write_text(
                    "from order_payment.payment.adapters.connectors.stripe import PaymentProvider\n"
                    "def connectors():\n    return {'task.payment': PaymentProvider()}\n"
                )
                monkeypatch.chdir(tmp_path)
                found = await command("reconcile", "--wait", "1", "--connectors", "parties:connectors")
                assert found["compared"]["effects"] == 0

    asyncio.run(scenario())
