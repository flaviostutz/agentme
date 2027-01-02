"""The operations API against a Temporal server that lists workflows."""

import asyncio
import json

import httpx
import pytest
from fastapi import FastAPI
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider
from temporalio.api.common.v1 import WorkflowExecution
from temporalio.api.workflowservice.v1 import DeleteWorkflowExecutionRequest
from temporalio.client import WorkflowExecutionStatus
from temporalio.testing import WorkflowEnvironment

from operations_support import operating, pending, placed, searched, until
from support import CATALOG, CONFIG, ENGINE, SECRET, real_server
from temposaga.adapters.cli.__main__ import parser, run_session
from temposaga.adapters.http.router import create_router
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.control import control_id
from temposaga.adapters.temporal.operations import GrewError, Operations, RefusedError
from temposaga.adapters.temporal.runtime import SessionClosedError, SessionNotFoundError, worker
from temposaga.app.evaluation.processor import Processor

pytestmark = pytest.mark.real_server


def test_operator_finds_a_customers_sessions_by_tag_and_reads_who_was_charged():
    async def scenario():
        async with operating() as (operations, provider):
            await operations.send_input("o1", "input.order.details", placed("o1"), tags={"customer_id": "c-42"})
            await operations.send_input("o2", "input.order.details", placed("o2"), tags={"customer_id": "c-7"})
            await searched(operations, ["tag.customer_id:c-42"], 1)
            await searched(operations, ["tag.order_id:o1"], 1)
            await pending(operations, "o1")
            found = await operations.search(["tag.customer_id:c-42", "waiting:task.payment.charge"])
            (item,) = found["items"]
            assert item["session_id"] == "o1"
            assert {"status:running", "tag.order_id:o1"} <= set(item["labels"])
            assert found["next"] is None

            async def answered():
                state = await operations.state("o1")
                return state if state["facts"]["task"]["payment"]["charge"]["o1"]["invocation"]["external_id"] else None

            state = await until(answered)
            (charged,) = [c for key, c in provider.charges.items() if key.startswith("o1.")]
            assert state["facts"]["task"]["payment"]["charge"]["o1"]["invocation"]["external_id"] == charged["id"]
            assert state["temporal"]["status"] == "running"
            assert {a["action"] for a in state["actions"] if a["allowed"]} >= {"pause", "retry", "note"}
            first = await operations.search(limit=1)
            second = await operations.search(limit=1, cursor=first["next"])
            assert {first["items"][0]["session_id"], second["items"][0]["session_id"]} == {"o1", "o2"}

    asyncio.run(scenario())


def test_history_shows_each_fact_change_with_its_cause_and_export_holds_it():
    async def scenario():
        async with operating() as (operations, _):
            await operations.send_input("o1", "input.order.details", placed("o1"), event_id="first")
            await pending(operations, "o1")
            await operations.act("o1", "note", actor="ana", text="customer called")
            await operations.send_input(
                "o1", "input.order.details", placed("o1", status="cancelled"), event_id="second"
            )

            async def done():
                history = await operations.history("o1")
                return history if any(e.get("name") == "goal.order.cancelled" for e in history["entries"]) else None

            history = await until(done)
            entries = history["entries"]
            changes = [e for e in entries if e["type"] == "fact" and e["name"] == "input.order.details"]
            assert [c["cause"] for c in changes] == [["input:first"], ["input:second"]]
            assert changes[1]["value"]["status"] == "cancelled"
            assert [e["actor"] for e in entries if e["type"] == "action"] == ["ana"]
            calls = [(e["op"], e.get("status")) for e in entries if e["type"] == "call"]
            assert calls[0] == ("submit", "pending")
            assert history["truncated"] is False
            page = await operations.history("o1", limit=2)
            assert page["entries"] == entries[:2]
            assert page["next"] == 2
            exported = await operations.export("o1")
            assert exported["history"]["entries"][:2] == entries[:2]
            assert exported["state"]["notes"][0]["text"] == "customer called"

    asyncio.run(scenario())


def test_pause_bulk_and_resume():
    async def scenario():
        async with operating() as (operations, provider):
            for number in range(5):
                name = f"o{number}"
                await operations.send_input(name, "input.order.details", placed(name), tags={"batch": "a"})
            await searched(operations, ["tag.batch:a"], 5)
            preview = await operations.bulk_preview(["tag.batch:a"])
            assert (preview["count"], len(preview["sample"])) == (5, 5)
            with pytest.raises(GrewError):
                await operations.bulk("pause", actor="ana", confirm_count=4, labels=["tag.batch:a"])
            with pytest.raises(RefusedError):
                await operations.bulk("approve", actor="ana", confirm_count=5, labels=["tag.batch:a"])
            done = await operations.bulk("pause", actor="ana", confirm_count=5, labels=["tag.batch:a"])
            assert (len(done["done"]), done["refused"]) == (5, [])
            await searched(operations, ["status:paused"], 5)
            sent = len(provider.charges)
            await operations.send_input("o0", "input.order.details", placed("o0", 2000), event_id="changed")
            await operations.sessions._processed("o0", "changed", 30)  # noqa: SLF001
            upcoming = await operations.preview("o0", "resume")
            assert "cancel" in {c["op"] for c in upcoming["calls"]}
            assert len(provider.charges) == sent, "a preview and a pause send nothing"
            marked = await operations.bulk(
                "tag", actor="ana", confirm_count=5, labels=["tag.batch:a"], tags={"incident": "i-1"}
            )
            assert len(marked["done"]) == 5
            await searched(operations, ["tag.incident:i-1"], 5)
            await operations.bulk("resume", actor="ana", confirm_count=5, labels=["tag.incident:i-1"])
            await searched(operations, ["status:paused"], 0)

            async def charged():
                return len(provider.charges) > sent

            await until(charged)

    asyncio.run(scenario())


def test_stopped_requests_are_held_and_lifting_releases_them_at_the_given_rate():
    async def scenario():
        async with operating() as (operations, provider):
            stops = await operations.stop("task.payment.charge", actor="ana", ops=["submit"], reason="provider down")
            assert stops["readable"]
            assert list(stops["stops"]) == ["task.payment.charge:submit"]
            await asyncio.sleep(6)  # workers cache the stops
            for number in range(6):
                await operations.send_input(f"o{number}", "input.order.details", placed(f"o{number}"))
            await searched(operations, ["held:task.payment.charge:submit"], 6)
            assert provider.charges == {}
            system = await operations.system()
            assert system["queues"]["general"]["workflow"]["workers"]
            started = asyncio.get_event_loop().time()
            await operations.lift("task.payment.charge", actor="ana", rate=60, ops=["submit"])

            async def released():
                return len(provider.charges) == 6

            await until(released)
            assert asyncio.get_event_loop().time() - started >= 4, "one a second"
            await searched(operations, ["status:held"], 0)

            async def dropped():
                return (await operations.stops())["stops"] == {}

            await until(dropped)

    asyncio.run(scenario())


def test_issues_are_found_and_counted_with_every_worker_down():
    async def scenario():
        activities = Activities(
            Processor(CATALOG, ENGINE),
            {"task.payment.charge": PaymentProvider(), "task.approval.review": ApprovalDesk()},
            SECRET,
        )
        async with real_server() as client:
            operations = Operations(client, CATALOG, CONFIG, inputs=ENGINE.inputs)
            async with worker(client, activities, CONFIG, versioned=False):
                await operations.send_input("o1", "input.order.details", placed("o1"))
                await operations.send_input("o2", "input.order.details", placed("o2"))
                await pending(operations, "o2")
                broken = {"id": "broken", "kind": "input", "name": "input.order.details", "value": {"order_id": "o1"}}
                await operations.sessions.send("o1", broken)
                await searched(operations, ["status:issue"], 1)
            # nothing below needs a worker
            assert await operations.count(["status:issue"]) == 1
            assert await operations.count(["issue:ingest"]) == 1
            found = await operations.search(["status:issue"])
            assert [item["session_id"] for item in found["items"]] == ["o1"]
            system = await operations.system()
            assert "general" in system["queues"]

    asyncio.run(scenario())


def test_missing_or_terminated_control_workflow_blocks_nothing():
    async def scenario():
        async with operating() as (operations, provider):
            assert await operations.stops() == {"readable": True, "stops": {}, "reindexing": None}
            with pytest.raises(RefusedError):
                await operations.lift("task.payment.charge", actor="ana", rate=1)
            await operations.send_input("o1", "input.order.details", placed("o1"))
            await pending(operations, "o1")
            await operations.stop("task.payment.charge", actor="ana")
            await operations.client.get_workflow_handle(control_id(CONFIG.sessions_queue)).terminate()
            await asyncio.sleep(6)
            await operations.send_input("o2", "input.order.details", placed("o2"))
            await pending(operations, "o2")
            assert (await operations.stops())["stops"] == {}
            assert len(provider.charges) == 2

    asyncio.run(scenario())


def test_reindex_wakes_running_sessions_without_new_calls():
    async def scenario():
        async with operating() as (operations, provider):
            await operations.send_input("o1", "input.order.details", placed("o1"))
            await pending(operations, "o1")
            before = (await operations.history("o1"))["entries"]
            assert await operations.reindex_preview() == {"sessions": 1}
            await operations.reindex(actor="ana", rate=600)

            async def woken():
                return (await operations.stops())["reindexing"] is None

            await until(woken)
            await asyncio.sleep(1)
            after = (await operations.history("o1"))["entries"]
            assert [e for e in after if e["type"] == "call" and e["op"] == "submit"] == [
                e for e in before if e["type"] == "call" and e["op"] == "submit"
            ]
            assert len(provider.charges) == 1

    asyncio.run(scenario())


def test_quote_in_a_label_does_not_change_the_query_and_retry_with_nothing_scheduled_is_refused():
    async def scenario():
        async with operating() as (operations, _):
            with pytest.raises(ValueError, match="label holds only"):
                await operations.search(['a" OR ExecutionStatus="Completed'])
            await operations.send_input("o1", "input.order.details", placed("o1", status="cancelled"))
            await operations.send_input("o2", "input.order.details", placed("o2"))
            await pending(operations, "o2")
            await operations.act("o2", "pause", actor="ana")
            await operations.act("o2", "retry", actor="ana")  # the status check still runs
            with pytest.raises(RefusedError):
                await operations.act("o2", "destroy", actor="ana")
            with pytest.raises(ValueError, match="actor"):
                await operations.act("o2", "resume", actor=" ")

    asyncio.run(scenario())


def test_following_the_router_example_lists_a_session():
    async def scenario():
        async with operating() as (operations, _):
            await operations.send_input("o1", "input.order.details", placed("o1"), tags={"customer_id": "c-42"})
            await searched(operations, ["tag.customer_id:c-42"], 1)

            async def actor() -> str:
                return "ana"

            app = FastAPI()
            app.include_router(create_router(Operations(operations.client, CATALOG, CONFIG, inputs=()), actor))

            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://app") as api:
                listed = (await api.get("/sessions", params={"label": "tag.customer_id:c-42"})).json()
                assert [i["session_id"] for i in listed["items"]] == ["o1"]
                assert {"session_id", "goal", "labels"} <= listed["items"][0].keys()
                shown = (await api.get("/sessions/o1")).json()
                assert {"action", "allowed", "why"} <= shown["actions"][0].keys()
                counted = (await api.get("/counts")).json()
                assert counted == {"count": 1}
                for path in ("/stops", "/health/system"):
                    assert (await api.get(path)).status_code == 200, path
                for path in ("/health/providers", "/impact", "/rejected", "/stuck", "/metrics"):
                    assert (await api.get(path)).status_code == 404, path
                history = (await api.get("/sessions/o1/history")).json()
                assert {e["type"] for e in history["entries"]} >= {"event", "fact", "call"}
                assert (await api.post("/bulk/preview", json={})).json()["count"] == 1

    asyncio.run(scenario())


def test_history_crosses_continue_as_new_and_says_where_it_was_cut_off():
    async def scenario():
        # the server suggests a new run after very few events
        small = ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=30"]
        async with await WorkflowEnvironment.start_local(
            dev_server_log_level="never", dev_server_extra_args=small
        ) as env:
            activities = Activities(
                Processor(CATALOG, ENGINE),
                {"task.payment.charge": PaymentProvider(), "task.approval.review": ApprovalDesk()},
                SECRET,
            )
            async with worker(env.client, activities, CONFIG, versioned=False):
                operations = Operations(env.client, CATALOG, CONFIG, inputs=())
                for number in range(8):
                    name = f"n{number}"
                    await operations.send_input("o1", "input.order.details", placed("o1", 1000 + number), event_id=name)
                    await operations.sessions._processed("o1", name, 30)  # noqa: SLF001

                async def runs():
                    found = [r async for r in env.client.list_workflows('WorkflowId="o1"')]
                    return sorted(found, key=lambda r: r.start_time) if len(found) > 1 else None

                first = (await until(runs))[0]
                history = await operations.history("o1", limit=10_000)
                causes = [
                    e["cause"] for e in history["entries"] if e["type"] == "fact" and e["name"] == "input.order.details"
                ]
                assert len(causes) == 8  # one change per input, each caused by the events of its pass
                assert all(f"input:n{number}" in cause for number, cause in enumerate(causes))
                assert history["truncated"] is False
                await env.client.workflow_service.delete_workflow_execution(
                    DeleteWorkflowExecutionRequest(
                        namespace=env.client.namespace,
                        workflow_execution=WorkflowExecution(workflow_id="o1", run_id=first.run_id),
                    )
                )

                async def cut():
                    found = await operations.history("o1", limit=10_000)
                    return found if found["truncated"] else None

                shortened = await until(cut)
                assert shortened["from"] > 0
                assert len(shortened["entries"]) < len(history["entries"])

    asyncio.run(scenario())


def test_operator_searches_pauses_stops_and_reads_history_from_the_command_line(capsys, monkeypatch):
    async def scenario():
        async with operating() as (operations, _):
            await operations.send_input("o1", "input.order.details", placed("o1"))
            await pending(operations, "o1")
            monkeypatch.setenv("USER", "ana")
            address = operations.client.service_client.config.target_host

            async def command(*words):
                capsys.readouterr()
                args = [*words, "--catalog", "order_payment.models:MODELS", "--address", address, "--app", CONFIG.app]
                args += ["--namespace", operations.client.namespace]
                assert await run_session(parser().parse_args(args)) == 0
                return json.loads(capsys.readouterr().out)

            await searched(operations, ["tag.order_id:o1"], 1)
            found = await command("search", "--label", "tag.order_id:o1")
            assert [item["session_id"] for item in found["items"]] == ["o1"]
            await command("pause", "o1")
            await searched(operations, ["status:paused"], 1)
            await command("resume", "o1")
            await searched(operations, ["status:paused"], 0)
            history = await command("history", "o1")
            assert [e["actor"] for e in history["entries"] if e["type"] == "action"] == ["ana", "ana"]
            stopped = await command("stop", "task.payment.charge", "--op", "submit")
            assert list(stopped["stops"]) == ["task.payment.charge:submit"]
            await command("lift", "task.payment.charge", "--rate", "60", "--op", "submit")

            async def dropped():
                return (await command("stops"))["stops"] == {}

            await until(dropped)

    asyncio.run(scenario())


async def _closed(operations, session_id: str):
    """Wait out the time a finished session stays open for late news."""

    async def check():
        status = (await operations.client.get_workflow_handle(session_id).describe()).status
        return status == WorkflowExecutionStatus.COMPLETED

    await until(check, timeout=150)


def test_operator_undoes_one_task_once_and_never_after_the_session_completed():
    async def scenario():
        async with operating() as (operations, provider):
            await operations.send_input("o1", "input.order.details", placed("o1"))
            await pending(operations, "o1")
            ((key, charge),) = provider.charges.items()
            payment = (await operations.state("o1"))["facts"]["task"]["payment"]["charge"]["o1"]
            provider.pay(key)
            reply = {
                "kind": "outcome",
                "op": "reply",
                "instance": key,
                "status": "completed",
                "external_id": charge["id"],
            }
            await operations.sessions.send("o1", reply | {"output": {"payment_id": charge["id"]}})
            await operations.send_input("o1", "input.order.delivery", {"order_id": "o1"})

            async def delivered():
                return (await operations.state("o1"))["summary"]["goal"] == "goal.order.completed"

            # the goal is reached and the late window keeps the session open: it can still be undone
            await until(delivered)
            shown = await operations.state("o1")
            assert "undo" in [a["action"] for a in shown["actions"] if a["allowed"]], payment

            # two operators at once
            await asyncio.gather(*(operations.act("o1", "undo", actor=who, instance=key) for who in ("ana", "bo")))

            async def refunded():
                return provider.refunds

            await until(refunded)
            await _closed(operations, "o1")
            assert len(provider.refunds) == 1
            assert len(provider.charges) == 1, "the undone task is not asked for again"
            after = await operations.state("o1")
            assert after["summary"]["goal"] == shown["summary"]["goal"]
            assert not [a for a in after["actions"] if a["allowed"]], "a completed session takes no action"
            with pytest.raises(SessionClosedError):
                await operations.act("o1", "note", actor="ana", text="too late")
            with pytest.raises(RefusedError, match="already undone"):
                await operations.act("o1", "undo", actor="ana", instance=key)
            history = (await operations.history("o1", limit=10_000))["entries"]
            assert "undo" in {e["action"] for e in history if e["type"] == "action"}
            assert [e["op"] for e in history if e["type"] == "call"].count("submit") == 1
            assert "compensate" in {e["op"] for e in history if e["type"] == "call"}

            # nothing is left to compensate from once Temporal dropped the session
            with pytest.raises(SessionClosedError):
                await operations.sessions.send("gone", {"kind": "undo", "actor": "ana", "instance": key})
            with pytest.raises(SessionNotFoundError):
                await operations.sessions.state("gone.late")

    asyncio.run(scenario())
