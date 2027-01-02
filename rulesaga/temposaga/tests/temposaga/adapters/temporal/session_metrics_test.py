"""What reaches the meters of the Temporal SDK, and a collector, from a session on a test server."""

import asyncio
import threading
import time
from collections import defaultdict
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any

import pytest
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider
from temporalio.runtime import MetricBuffer, Runtime, TelemetryConfig
from temporalio.testing import ActivityEnvironment
from temporalio.worker import Replayer

from support import CATALOG, ENGINE, SECRET, order, running
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.metrics import emit
from temposaga.adapters.temporal.runtime import telemetry
from temposaga.adapters.temporal.workflow import SessionWorkflow
from temposaga.app.evaluation.processor import Processor
from temposaga.app.facts.metrics import ENGINE_METRICS


def _runtime() -> tuple[Runtime, MetricBuffer]:
    buffer = MetricBuffer(100_000)
    return Runtime(telemetry=TelemetryConfig(metrics=buffer)), buffer


def _own(buffer: MetricBuffer) -> dict[str, list[Any]]:
    """The updates of the metrics of this library and its rules, by name."""
    found: dict[str, list[Any]] = defaultdict(list)
    for update in buffer.retrieve_updates():
        if not update.metric.name.startswith("temporal_"):
            found[update.metric.name].append(update)
    return found


def test_a_session_records_its_metrics_once_and_not_again_on_replay():
    runtime, buffer = _runtime()

    async def scenario():
        async with running(PaymentProvider(), runtime=runtime) as (env, sessions):
            await sessions.send_input("o1", "input.order.details", order(4000), event_id="open")
            await env.sleep(5)
            await sessions.send_input("o1", "input.order.details", order(4000, "cancelled"))
            await env.sleep(600)
            await env.client.get_workflow_handle("o1").result()
            found = _own(buffer)
            history = await env.client.get_workflow_handle("o1").fetch_history()
            await Replayer(workflows=[SessionWorkflow], runtime=runtime).replay_workflow(history)
            return found, _own(buffer)

    found, replayed = asyncio.run(scenario())
    for name in ("workflow_start_total", "workflow_goal_total", "workflow_completed_total"):
        assert [u.value for u in found[name]] == [1], name
    (amount,) = found["orders_amount_minor_total"]
    assert amount.value == 4000
    assert amount.metric.description == "Amount of orders that reached a goal, in minor units."
    assert {"app": "rulesaga", "build_id": ENGINE.build, "postage": "paid"}.items() <= amount.attributes.items()
    for name, updates in found.items():
        if name in ENGINE_METRICS:
            assert updates[0].metric.description == ENGINE_METRICS[name].description, name
            assert {"app", "build_id"} <= set(updates[0].attributes), name
    assert {u.attributes["kind"] for u in found["ruleset_load_duration"]} <= {"rules", "data"}
    assert not replayed


def test_a_pass_that_cannot_run_raises_one_issue():
    runtime, buffer = _runtime()

    class Broken(Activities):
        def _loads(self) -> list[list[Any]]:
            msg = "no"
            raise RuntimeError(msg)

    async def scenario():
        async with running(PaymentProvider(), runtime=runtime, activities=Broken) as (env, sessions):
            await sessions.send_input("o1", "input.order.details", order())
            await env.sleep(3000)
            return _own(buffer)

    found = asyncio.run(scenario())
    assert [(u.value, u.attributes["kind"]) for u in found["issue_raised_total"]] == [(1, "rule_activity_failed")]
    assert "signals_received_total" not in found


def test_rules_loads_are_reported_by_the_pass_that_made_them():
    engine = ENGINE.with_data(ENGINE.given)
    engine.drain_loads()
    engine.loads.append(7)
    connectors = {"task.payment.charge": PaymentProvider(), "task.approval.review": PaymentProvider()}
    activities = Activities(Processor(CATALOG, engine), connectors, SECRET)
    assert activities._loads() == [["ruleset_load_duration", 7, {"kind": "rules"}]]  # noqa: SLF001
    assert activities._loads() == []  # noqa: SLF001


def test_a_meter_that_fails_stops_nothing(caplog):
    def broken() -> Any:
        raise RuntimeError

    emit(broken, [["workflow_start_total", 1, {}]], {})
    assert "metric not recorded: RuntimeError" in caplog.text


def test_the_collector_gets_names_instance_and_buckets():
    received: list[bytes] = []

    class Collector(BaseHTTPRequestHandler):
        def do_POST(self):
            received.append(self.rfile.read(int(self.headers["content-length"])))
            self.send_response(200)
            self.end_headers()

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            pass

    server = HTTPServer(("127.0.0.1", 0), Collector)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    runtime = telemetry(f"http://127.0.0.1:{server.server_port}/v1/metrics", http=True)
    emit(lambda: runtime.metric_meter, [["rule_eval_rounds_total", 3, {}], ["workflow_start_total", 1, {}]], {})
    end = time.monotonic() + 10
    while not any(b"rule_eval_rounds_total" in body for body in received) and time.monotonic() < end:
        time.sleep(0.1)
    server.shutdown()
    body = received[-1]
    assert b"rule_eval_rounds_total" in body
    assert b"workflow_start_total" in body
    assert b"temporal_workflow_start_total" not in body
    assert b"instance" in body


def _calls(provider: PaymentProvider, runtime: Runtime, buffer: MetricBuffer) -> dict[str, list[Any]]:
    async def scenario():
        async with running(provider, runtime=runtime) as (env, sessions):
            await sessions.send_input("o1", "input.order.details", order())
            await env.sleep(30)
            return _own(buffer)

    return asyncio.run(scenario())


def test_every_call_is_measured_by_task_operation_and_status():
    runtime, buffer = _runtime()
    found = _calls(PaymentProvider(), runtime, buffer)
    (first, *_) = found["task_call_total"]
    labels = {
        "app": "rulesaga",
        "build_id": ENGINE.build,
        "task_type": "task.payment.charge",
        "op": "submit",
        "queue": "general",
        "status": "pending",
    }
    assert labels.items() <= first.attributes.items()
    assert first.value == 1
    assert len(found["task_call_duration"]) == len(found["task_call_total"])
    assert len(found["task_call_wait_duration"]) == len(found["task_call_total"])
    assert "task_call_error_total" not in found
    assert "task_call_retry_total" not in found


def test_a_call_that_raises_counts_its_error_by_class_name():
    class Down(PaymentProvider):
        async def submit(self, ctx):
            msg = "card 4111 declined"
            raise ConnectionError(msg)

    runtime, buffer = _runtime()
    found = _calls(Down(), runtime, buffer)
    (error,) = [u for u in found["task_call_error_total"] if u.attributes["op"] == "submit"]
    assert error.attributes["error"] == "ConnectionError"
    assert "4111" not in str([dict(u.attributes) for updates in found.values() for u in updates])


def test_a_stopped_call_is_counted_as_skipped_and_not_as_a_call():
    activities = _activities()
    command = {"type": "task.payment.charge", "op": "cancel", "settings": {"attempts": 1}}
    assert activities._reason(command, {"calls": 2}) == "exhausted"  # noqa: SLF001
    assert activities._reason(command, {"calls": 1}) == "stopped"  # noqa: SLF001
    activities.frozen = True
    assert activities._reason(command, {"calls": 1}) == "frozen"  # noqa: SLF001


def _activities() -> Activities:
    connectors = {"task.payment.charge": PaymentProvider(), "task.approval.review": PaymentProvider()}
    return Activities(Processor(CATALOG, ENGINE), connectors, SECRET)


@pytest.mark.parametrize(
    ("reason", "op", "attempt", "frozen"),
    [("frozen", "cancel", 1, True), ("exhausted", "submit", 9, False), ("stopped", "poll", 1, False)],
)
def test_a_call_answered_without_its_provider_is_counted_by_reason(reason, op, attempt, frozen):
    class Stopped(Activities):
        async def _stopped(self, command, operation):
            return True

    runtime, buffer = _runtime()
    env = ActivityEnvironment()
    env.info = replace(env.info, attempt=attempt, task_queue="general")
    env.metric_meter = runtime.metric_meter
    connectors = {"task.payment.charge": PaymentProvider(), "task.approval.review": ApprovalDesk()}
    served = Stopped(Processor(CATALOG, ENGINE), connectors, SECRET, frozen=frozen)
    command = {"op": op, "type": "task.payment.charge", "key": "k1", "settings": {"attempts": 3}}

    asyncio.run(env.run(served.execute, command))

    found = _own(buffer)
    assert list(found) == ["task_call_skipped_total"]
    (update,) = found["task_call_skipped_total"]
    assert update.value == 1
    assert {"reason": reason, "op": op, "task_type": "task.payment.charge"}.items() <= update.attributes.items()
