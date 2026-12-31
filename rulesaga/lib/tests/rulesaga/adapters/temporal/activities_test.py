"""One activity per task operation: names, required methods, retries, stops and the call log."""

import asyncio
import dataclasses
import json
import time
from datetime import timedelta

import pytest
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider
from temporalio import activity
from temporalio.testing import ActivityEnvironment

from rulesaga.adapters.temporal.activities import Activities
from rulesaga.app.evaluation.ports import DEADLINE
from rulesaga.app.evaluation.processor import Processor
from rulesaga.app.facts.catalog import Operation
from rulesaga.app.saga.contract import ExecutionResult, Status
from support import CATALOG, ENGINE, SECRET


def activities_of(provider) -> Activities:
    connectors = {"task.payment.charge": provider, "task.approval.review": ApprovalDesk()}
    return Activities(Processor(CATALOG, ENGINE), connectors, SECRET)


def command(op: str = "submit", **settings) -> dict:
    case = {
        "type": "task.payment.charge",
        "op": op,
        "session_id": "s",
        "instance": "i",
        "key": "i",
        "external_id": None,
    }
    return {**case, "params": {"amount_minor": 1234}, "settings": {"attempts": 1, **settings}}


def named(handler) -> str:
    return str(activity._Definition.must_from_callable(handler).name)  # noqa: SLF001


def test_each_operation_of_a_task_is_an_activity_of_its_own():
    names = [named(handler) for handler in activities_of(PaymentProvider()).handlers()]
    charge = [name for name in names if name.startswith("task.payment.charge:")]
    assert charge == [f"task.payment.charge:{op}" for op in ("submit", "poll", "cancel", "compensate", "poll_undo")]
    assert "task.approval.review:compensate" not in names


def test_a_connector_without_a_declared_method_is_refused():
    class Half:
        async def submit(self, ctx):
            return ExecutionResult(Status.COMPLETED)

    with pytest.raises(ValueError, match=r"task\.payment\.charge\.poll"):
        activities_of(Half())


def test_the_log_of_a_call_holds_its_notes_and_neither_parameters_nor_reply():
    class Noting(PaymentProvider):
        async def submit(self, ctx):
            ctx.note("asked the provider")
            return ExecutionResult(Status.COMPLETED, "r1", {"payment_id": "secret-reply"})

    beats = []
    env = ActivityEnvironment()
    env.on_heartbeat = lambda record: beats.append(json.dumps(record))
    answer = asyncio.run(env.run(activities_of(Noting()).execute, command()))
    log = answer["log"]
    assert (log["op"], log["key"], log["attempt"], log["status"]) == ("submit", "i", 1, "completed")
    assert log["notes"] == ["asked the provider"]
    assert not any(word in json.dumps(log) for word in ("1234", "secret-reply"))
    assert "asked the provider" in beats[-1]


def test_an_error_is_raised_for_temporal_to_retry_until_the_last_attempt():
    class Broken(PaymentProvider):
        async def submit(self, ctx):
            msg = "down"
            raise ConnectionError(msg)

    activities, env = activities_of(Broken()), ActivityEnvironment()
    with pytest.raises(ConnectionError):
        asyncio.run(env.run(activities.execute, command(attempts=2)))
    env.info = dataclasses.replace(env.info, attempt=2)
    answer = asyncio.run(env.run(activities.execute, command(attempts=2)))
    assert (answer["status"], answer["log"]["error"]) == ("unknown", "ConnectionError")
    never = command(attempts=2, non_retryable=["ConnectionError"])
    env.info = dataclasses.replace(env.info, attempt=1)
    assert asyncio.run(env.run(activities.execute, never))["status"] == "unknown"


def test_a_stop_ends_the_retries():
    class Stops:
        async def read(self, releases=None):
            return {"task.payment.charge:submit": 1}

    provider = PaymentProvider()
    activities, env = activities_of(provider), ActivityEnvironment()
    activities.stops = Stops()  # ty: ignore[invalid-assignment]
    env.info = dataclasses.replace(env.info, attempt=2)
    answer = asyncio.run(env.run(activities.execute, command(attempts=3)))
    assert answer["status"] == "unknown"
    assert provider.charges == {}


@pytest.mark.parametrize(
    ("attempt", "previous"),
    [(2, ()), (1, ({"calls": 1},))],
    ids=["run again after a pause", "run again after a reset"],
)
def test_a_call_with_no_attempt_left_is_not_sent_to_the_party_again(attempt, previous):
    provider = PaymentProvider()
    env = ActivityEnvironment()
    env.info = dataclasses.replace(env.info, attempt=attempt, heartbeat_details=previous)
    answer = asyncio.run(env.run(activities_of(provider).execute, command()))
    assert (answer["status"], answer["detail"]) == ("unknown", "not called again: no attempt left")
    assert provider.charges == {}


def test_a_quiet_call_with_a_heartbeat_timeout_keeps_reporting():
    class Slow(PaymentProvider):
        async def submit(self, ctx):
            await asyncio.sleep(0.35)
            return ExecutionResult(Status.COMPLETED)

    beats = []
    env = ActivityEnvironment()
    env.on_heartbeat = beats.append
    asyncio.run(env.run(activities_of(Slow()).execute, command(heartbeat=0.3)))
    assert len(beats) >= 3  # the start and at least two while waiting


def test_every_operation_has_a_heartbeat_timeout_unless_it_is_turned_off():
    assert Operation().heartbeat == 60
    assert Operation(heartbeat=None).heartbeat is None
    charge = CATALOG.tasks["task.payment.charge"]
    assert charge.activity_settings("submit")["heartbeat"] == 60
    off = dataclasses.replace(charge, operations={"submit": Operation(heartbeat=None)})
    assert "heartbeat" not in off.activity_settings("submit")


def test_a_pass_must_end_before_temporal_gives_up_on_it():
    deadlines: list[float] = []
    activities = activities_of(PaymentProvider())
    run = activities.processor.process

    def noting(*args, **options):
        deadlines.append(DEADLINE.get() or 0)
        return run(*args, **options)

    activities.processor.process = noting
    env = ActivityEnvironment()
    env.info = dataclasses.replace(env.info, start_to_close_timeout=timedelta(seconds=100))
    before = time.monotonic()
    asyncio.run(env.run(activities.process, "s", None, [], 0, []))
    assert 79 < deadlines[0] - before < 81
