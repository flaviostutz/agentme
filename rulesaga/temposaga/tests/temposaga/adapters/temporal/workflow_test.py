"""The session workflow on a time-skipping Temporal test server."""

import asyncio

import pytest
from order_payment.payment.adapters.connectors.stripe import PaymentProvider
from temporalio.exceptions import ActivityError, ApplicationError, TimeoutType
from temporalio.exceptions import TimeoutError as ActivityTimeoutError
from temporalio.worker import Replayer

from support import CATALOG, ENGINE, SECRET, key, order, running
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.runtime import SessionClosedError
from temposaga.adapters.temporal.workflow import SessionWorkflow, pass_failure
from temposaga.app.evaluation.processor import Processor
from temposaga.app.saga.contract import ExecutionResult, Status


def test_pay_order_then_cancel_refunds_once_in_temporal():
    async def scenario():
        provider = PaymentProvider()
        async with running(provider) as (env, sessions):
            await sessions.send_input("o1", "input.order.details", order(), event_id="open")
            await env.sleep(5)
            provider.pay(key("o1", "open"))
            await env.sleep(120)
            state = await sessions.state("o1")
            assert state["instances"][key("o1", "open")]["reply"] == {"payment_id": "pay-1"}
            await sessions.send_input("o1", "input.order.details", order(status="cancelled"))
            await env.sleep(120)
            result = await env.client.get_workflow_handle("o1").result()
            assert result["goal"] == "goal.order.cancelled"
            history = await env.client.get_workflow_handle("o1").fetch_history()
            await Replayer(workflows=[SessionWorkflow]).replay_workflow(history)
            assert len(provider.charges) == len(provider.refunds) == 1
            with pytest.raises(SessionClosedError):
                await sessions.send_input("o1", "input.order.details", order())
            with pytest.raises(SessionClosedError):
                await sessions.send("o1", {"kind": "reopen"})

    asyncio.run(scenario())


def test_refused_refund_keeps_the_session_running_with_an_issue():
    class NoRefunds(PaymentProvider):
        async def compensate(self, ctx):
            return ExecutionResult(Status.REFUSED)

    async def scenario():
        provider = NoRefunds()
        async with running(provider) as (env, sessions):
            await sessions.send_input("o1", "input.order.details", order(), event_id="open")
            await env.sleep(5)
            provider.pay(key("o1", "open"))
            await env.sleep(120)
            await sessions.send_input("o1", "input.order.details", order(status="cancelled"))
            await env.sleep(3600)
            found = await sessions.state("o1")
            assert not found["completed"]
            await sessions.send("o1", {"kind": "settle", "instance": key("o1", "open"), "actor": "ops"})
            await env.sleep(3600)
            assert (await sessions.state("o1"))["completed"]

    asyncio.run(scenario())


def test_connector_answers_outside_the_contract_are_unknown():
    class Odd(PaymentProvider):
        async def submit(self, ctx):
            return ExecutionResult("paid")  # ty: ignore[invalid-argument-type]

    async def scenario():
        activities = Activities(
            Processor(CATALOG, ENGINE), {"task.payment.charge": Odd(), "task.approval.review": Odd()}, SECRET
        )
        command = {"type": "task.payment.charge", "op": "submit", "session_id": "s", "instance": "i", "key": "i"}
        answer = await activities.execute({**command, "params": {}, "external_id": None})
        assert answer["status"] == "unknown"
        assert answer["raised"]
        assert answer["detail"].startswith("ValueError: ")

    asyncio.run(scenario())


def test_a_failed_pass_names_why_without_quoting_facts():
    def failed(cause):
        error = ActivityError(
            "failed",
            scheduled_event_id=1,
            started_event_id=2,
            identity="w",
            activity_type="rules:eval",
            activity_id="1",
            retry_state=None,
        )
        error.__cause__ = cause
        return pass_failure(error, 60, 900)

    timeout = ActivityTimeoutError("t", type=TimeoutType.START_TO_CLOSE, last_heartbeat_details=[])
    assert failed(timeout) == "timeout: the pass gave no result within 60 seconds"
    unclaimed = ActivityTimeoutError("t", type=TimeoutType.SCHEDULE_TO_START, last_heartbeat_details=[])
    assert failed(unclaimed) == "timeout: no rules worker took the pass within 900 seconds"
    assert failed(ApplicationError("secret 42", type="ValueError")) == "ValueError"
