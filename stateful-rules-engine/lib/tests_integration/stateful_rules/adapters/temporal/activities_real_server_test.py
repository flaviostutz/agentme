"""One activity per operation on a real server: names, call log, timeouts, queues and metrics."""

import asyncio
import dataclasses
import threading
from datetime import timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider
from temporalio.api.common.v1 import WorkflowExecution
from temporalio.api.workflowservice.v1 import PauseActivityRequest, ResetActivityRequest, UnpauseActivityRequest
from temporalio.client import Client
from temporalio.testing import WorkflowEnvironment
from temporalio.worker import Replayer

from operations_support import until
from stateful_rules.adapters.connectors.rego.engine import RegoEngine
from stateful_rules.adapters.temporal.activities import Activities
from stateful_rules.adapters.temporal.history import read_history
from stateful_rules.adapters.temporal.runtime import Sessions, activity_worker, telemetry, worker
from stateful_rules.adapters.temporal.workflow import SessionWorkflow
from stateful_rules.app.evaluation.processor import Processor
from stateful_rules.app.facts.catalog import Catalog, Operation
from support import CATALOG, ENGINE, RULES, SECRET, key, order

pytestmark = pytest.mark.real_server
CHARGE = "task.payment.charge"


def changed(**charge) -> tuple[Catalog, RegoEngine]:
    """The example catalog with other settings for the charge, which keep the build."""
    tasks = [dataclasses.replace(t, **charge) if t.name == CHARGE else t for t in CATALOG.tasks.values()]
    catalog = Catalog(list(CATALOG.facts.values()), tasks, list(CATALOG.goals.values()))
    catalog.tags, catalog.tag_owners = CATALOG.tags, CATALOG.tag_owners
    return catalog, RegoEngine(RULES, verify=False)


def activities_of(provider, catalog: Catalog = CATALOG, engine: RegoEngine = ENGINE) -> Activities:
    connectors = {CHARGE: provider, "task.approval.review": ApprovalDesk()}
    return Activities(Processor(catalog, engine), connectors, SECRET)


async def calls(client, session_id: str, done: int = 1) -> list[dict]:
    """The connector calls of a session, once that many have an outcome."""

    async def read():
        entries, _ = await read_history(client, session_id)
        found = [e for e in entries if e["type"] == "call"]
        return found if sum("outcome" in e for e in found) >= done else None

    for _ in range(200):
        if found := await read():
            return found
        await asyncio.sleep(0.1)
    msg = "the calls did not end"
    raise AssertionError(msg)


async def scheduled(client, session_id: str) -> list[str]:
    history = await client.get_workflow_handle(session_id).fetch_history()
    return [
        event.activity_task_scheduled_event_attributes.activity_type.name
        for event in history.events
        if event.HasField("activity_task_scheduled_event_attributes")
    ]


def local():
    return WorkflowEnvironment.start_local(dev_server_log_level="never")


def test_a_call_is_named_by_task_and_operation_and_keeps_its_log():
    class Noting(PaymentProvider):
        async def invoke(self, ctx):
            ctx.note("sent to the provider")
            return await super().invoke(ctx)

    async def scenario():
        async with await local() as env, worker(env.client, activities_of(Noting()), versioned=False):
            sessions = Sessions(env.client)
            await sessions.send_input("o1", "input.order.details", order(), event_id="open")
            (call,) = await calls(env.client, "o1")
            assert f"{CHARGE}:invoke" in await scheduled(env.client, "o1")
            assert (call["op"], call["outcome"], call["log"]["notes"]) == (
                "invoke",
                "accepted",
                ["sent to the provider"],
            )

    asyncio.run(scenario())


def test_a_call_that_times_out_shows_what_it_logged():
    class Hanging(PaymentProvider):
        async def invoke(self, ctx):
            ctx.note("waiting for the provider")
            await asyncio.sleep(30)

    async def scenario():
        catalog, engine = changed(operations={"invoke": Operation(start_to_close=3)})
        activities = activities_of(Hanging(), catalog, engine)
        async with await local() as env, worker(env.client, activities, versioned=False):
            sessions = Sessions(env.client)
            await sessions.send_input("o1", "input.order.details", order(), event_id="open")
            (call,) = await calls(env.client, "o1")
            assert call["outcome"] == "unknown"
            assert "waiting for the provider" in call["log"]["notes"]

    asyncio.run(scenario())


@pytest.mark.parametrize("reset", [False, True], ids=["pause", "pause and reset"])
def test_a_paused_call_is_not_sent_to_the_party_again(reset):
    class Waiting(PaymentProvider):
        sent = 0

        async def invoke(self, ctx):
            self.sent += 1
            for _ in range(100):  # a pause reaches the call only with a heartbeat, which a note sends
                ctx.note("waiting for the provider")
                await asyncio.sleep(0.2)
            return await super().invoke(ctx)

    async def scenario():
        provider = Waiting()
        async with await local() as env, worker(env.client, activities_of(provider), versioned=False):
            await Sessions(env.client).send_input("o1", "input.order.details", order(), event_id="open")
            handle = env.client.get_workflow_handle("o1")

            async def pending():
                described = await handle.describe()
                return [
                    p for p in described.raw_description.pending_activities if p.activity_type.name.endswith("invoke")
                ]

            async def sent():
                return provider.sent

            async def paused():
                return [p for p in await pending() if p.paused and p.attempt == 2]

            await until(sent)
            (running,) = await pending()
            workflow_id, name = WorkflowExecution(workflow_id="o1"), env.client.namespace
            activity, service = running.activity_id, env.client.workflow_service
            await service.pause_activity(PauseActivityRequest(namespace=name, execution=workflow_id, id=activity))
            await until(paused)
            if reset:
                await service.reset_activity(ResetActivityRequest(namespace=name, execution=workflow_id, id=activity))
            await service.unpause_activity(UnpauseActivityRequest(namespace=name, execution=workflow_id, id=activity))
            call = (await calls(env.client, "o1"))[0]
            assert (call["op"], call["outcome"], provider.sent) == ("invoke", "unknown", 1)

    asyncio.run(scenario())


def test_a_queue_nobody_serves_is_not_sent_and_succeeds_once_served():
    async def scenario():
        catalog, engine = changed(
            task_queue="payments", resend_after=1, operations={"invoke": Operation(schedule_to_start=2)}
        )
        provider = PaymentProvider()
        activities = activities_of(provider, catalog, engine)
        async with await local() as env, worker(env.client, activities, versioned=False):
            sessions = Sessions(env.client)
            await sessions.send_input("o1", "input.order.details", order(), event_id="open")
            first = (await calls(env.client, "o1"))[0]
            assert (first["outcome"], provider.charges) == ("not_sent", {})
            async with activity_worker(env.client, activities, task_queue="payments", versioned=False):

                async def charged():
                    return key("o1", "open") in provider.charges

                await until(charged)
            history = await env.client.get_workflow_handle("o1").fetch_history()
            await Replayer(workflows=[SessionWorkflow]).replay_workflow(history)

    asyncio.run(scenario())


def test_settings_changed_under_the_same_build_reach_an_open_session():
    async def scenario():
        async with await local() as env:
            sessions = Sessions(env.client)
            provider = PaymentProvider()
            async with worker(env.client, activities_of(provider), versioned=False):
                await sessions.send_input("o1", "input.order.details", order(), event_id="open")
                await calls(env.client, "o1")
            catalog, engine = changed(operations={"cancel": Operation(start_to_close=7)})
            async with worker(env.client, activities_of(provider, catalog, engine), versioned=False):
                await sessions.send_input("o1", "input.order.details", order(status="cancelled"))
                await calls(env.client, "o1", done=2)
            history = await env.client.get_workflow_handle("o1").fetch_history()
            timeouts = {
                e.activity_task_scheduled_event_attributes.activity_type.name: (
                    e.activity_task_scheduled_event_attributes.start_to_close_timeout.seconds
                )
                for e in history.events
                if e.HasField("activity_task_scheduled_event_attributes")
            }
            assert (timeouts[f"{CHARGE}:invoke"], timeouts[f"{CHARGE}:cancel"]) == (120, 7)
            await Replayer(workflows=[SessionWorkflow]).replay_workflow(history)

    asyncio.run(scenario())


def test_sdk_metrics_reach_a_collector_with_the_activity_type():
    received: list[bytes] = []

    class Collector(BaseHTTPRequestHandler):
        def do_POST(self):
            received.append(self.rfile.read(int(self.headers["content-length"])))
            self.send_response(200)
            self.end_headers()

        def log_message(self, format, *args):  # noqa: A002
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Collector)
    threading.Thread(target=server.serve_forever, daemon=True).start()

    async def scenario():
        runtime = telemetry(
            f"http://127.0.0.1:{server.server_port}/v1/metrics", http=True, metric_periodicity=timedelta(seconds=1)
        )
        async with await local() as env:
            client = await Client.connect(env.client.service_client.config.target_host, runtime=runtime)
            async with worker(client, activities_of(PaymentProvider()), versioned=False):
                await Sessions(client).send_input("o1", "input.order.details", order(), event_id="open")
                await calls(client, "o1")

                async def exported():
                    return any(f"{CHARGE}:invoke".encode() in body for body in received)

                await until(exported)

    try:
        asyncio.run(scenario())
    finally:
        server.shutdown()
