"""Which queue every activity goes to, and what the configuration of a worker changes under open sessions."""

import asyncio
import dataclasses
from typing import Any

import pytest
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider
from temporalio.testing import WorkflowEnvironment
from temporalio.worker import Replayer

from regosaga import EngineBusyError, Evaluation, InvalidFactError
from support import CATALOG, SECRET, UNBUILT, Case, key, order
from temposaga.adapters.temporal.activities import Activities, queues_of
from temposaga.adapters.temporal.config import (
    CPU_BOUND,
    CPU_BOUND_RULES,
    GENERAL,
    MEM_BOUND,
    QueueConfig,
    TempoConfig,
    serve,
)
from temposaga.adapters.temporal.runtime import Sessions, worker
from temposaga.adapters.temporal.workflow import SessionWorkflow
from temposaga.app.evaluation.processor import Processor
from temposaga.app.facts.catalog import Catalog, FactType, Goal, Operation, TaskType
from temposaga.app.saga.contract import ExecutionResult, Status


def routed_catalog() -> Catalog:
    charge = dataclasses.replace(
        CATALOG.tasks["task.payment.charge"],
        task_queue=MEM_BOUND,
        operations={"poll": Operation(task_queue="ocr-status")},
    )
    tasks = [charge if t.name == charge.name else t for t in CATALOG.tasks.values()]
    catalog = Catalog(list(CATALOG.facts.values()), tasks, list(CATALOG.goals.values()), CATALOG.data_models)
    catalog.tags, catalog.tag_owners = CATALOG.tags, CATALOG.tag_owners
    return catalog


async def scheduled(client, session_id: str) -> set[tuple[str, str]]:
    history = await client.get_workflow_handle(session_id).fetch_history()
    return {
        (data.activity_type.name, data.task_queue.name)
        for event in history.events
        if (data := event.activity_task_scheduled_event_attributes).activity_type.name
    }


async def until(done) -> None:
    for _ in range(200):
        if await done():
            return
        await asyncio.sleep(0.05)
    pytest.fail("it did not happen")


def test_activity_names_and_queues_match_confirmed_example():
    async def scenario():
        config = TempoConfig(app="orders")
        provider = PaymentProvider()
        connectors = {"task.payment.charge": provider, "task.approval.review": ApprovalDesk()}
        activities = Activities(Processor(routed_catalog(), UNBUILT), connectors, SECRET)
        async with (
            await WorkflowEnvironment.start_time_skipping() as env,
            worker(env.client, activities, config, search_attributes=False, versioned=False),
        ):
            await Sessions(env.client, config, search_attributes=False).send_input(
                "o1", "input.order.details", order(), event_id="open"
            )
            await env.sleep(700)
            provider.pay(key("o1", "open"))
            await env.sleep(700)

            found = await scheduled(env.client, "o1")

            assert {
                ("rules:eval", "orders:cpu-bound"),
                ("task:payment.charge:submit", "orders:mem-bound"),
                ("task:payment.charge:poll", "orders:ocr-status"),
            } <= found

    asyncio.run(asyncio.wait_for(scenario(), 120))


def test_replay_after_a_change_of_the_rules_queue_and_the_call_limit_succeeds():
    async def scenario():
        before = TempoConfig(app="orders", rules_task_queue=CPU_BOUND_RULES)
        connectors = {"task.payment.charge": PaymentProvider(), "task.approval.review": ApprovalDesk()}
        activities = Activities(Processor(CATALOG, UNBUILT), connectors, SECRET)
        async with (
            await WorkflowEnvironment.start_time_skipping() as env,
            worker(env.client, activities, before, search_attributes=False, versioned=False),
        ):
            await Sessions(env.client, before, search_attributes=False).send_input("o1", "input.order.details", order())
            await env.sleep(700)
            assert ("rules:eval", "orders:cpu-bound:rules") in await scheduled(env.client, "o1")
            history = await env.client.get_workflow_handle("o1").fetch_history()

            serve(TempoConfig(app="orders", rules_task_queue=GENERAL, calls_per_session=1, pass_timeout=5))

            await Replayer(workflows=[SessionWorkflow]).replay_workflow(history)

    asyncio.run(asyncio.wait_for(scenario(), 120))


class Several:
    """Three tasks, wanted as long as the order is open."""

    version, digest = 1, "a"
    depends_on: dict = {}  # noqa: RUF012

    def evaluate(self, facts: dict[str, Any]) -> Evaluation:
        wanted = [{"name": "task.app.ask", "item": item, "rule": "r"} for item in ("a", "b", "c")]
        return Evaluation([], wanted if facts["app"]["order"]["status"] == "open" else [])


class Counting:
    """A connector that tells how many of its calls ran at the same time."""

    def __init__(self) -> None:
        self.running, self.most, self.done = 0, 0, 0

    async def submit(self, ctx):
        self.running += 1
        self.most = max(self.most, self.running)
        await asyncio.sleep(0.2)
        self.running -= 1
        self.done += 1
        return ExecutionResult(Status.COMPLETED)


@pytest.mark.parametrize(("limit", "most"), [(1, 1), (500, 3)])
def test_a_session_runs_at_most_the_configured_number_of_calls_at_once(limit, most):
    async def scenario():
        config = TempoConfig(app="orders", calls_per_session=limit)
        catalog = Catalog(
            [FactType("input.app.order")],
            [TaskType("task.app.ask", mode="sync", effect="read_only")],
            [Goal("goal.app.done", priority=1)],
        )
        connector = Counting()
        activities = Activities(Processor(catalog, Several()), {"task.app.ask": connector}, SECRET)
        async with (
            await WorkflowEnvironment.start_time_skipping() as env,
            worker(env.client, activities, config, search_attributes=False, versioned=False),
        ):
            await Sessions(env.client, config, search_attributes=False).send_input(
                "o1", "input.app.order", {"status": "open"}
            )

            async def all_done():
                return connector.done == 3

            await until(all_done)

        assert connector.most == most

    asyncio.run(asyncio.wait_for(scenario(), 60))


def test_a_worker_of_the_memory_queue_only_also_takes_the_workflow_tasks():
    async def scenario():
        config = TempoConfig(app="orders")
        connectors = {"task.payment.charge": PaymentProvider(), "task.approval.review": ApprovalDesk()}
        activities = Activities(Processor(CATALOG, UNBUILT), connectors, SECRET)
        async with (
            await WorkflowEnvironment.start_time_skipping() as env,
            worker(env.client, activities, config, queues=[MEM_BOUND], search_attributes=False, versioned=False),
        ):
            await Sessions(env.client, config, search_attributes=False).send_input("o1", "input.order.details", order())

            async def pass_scheduled():
                return ("rules:eval", "orders:cpu-bound") in await scheduled(env.client, "o1")

            await until(pass_scheduled)

    asyncio.run(asyncio.wait_for(scenario(), 60))


def test_light_operations_stay_on_general_unless_they_name_a_queue():
    task = TaskType(
        "task.app.ask", mode="async", task_queue=CPU_BOUND, operations={"cancel": Operation(task_queue="x")}
    )
    assert [task.queue_of(op) for op in ("submit", "compensate", "poll", "poll_undo", "cancel")] == [
        CPU_BOUND,
        CPU_BOUND,
        GENERAL,
        GENERAL,
        "x",
    ]
    assert queues_of(routed_catalog()) == [GENERAL, MEM_BOUND, "ocr-status"]


@pytest.mark.parametrize("name", ["", " x", "control"])
def test_a_reserved_or_empty_queue_name_is_refused(name):
    with pytest.raises(InvalidFactError, match="invalid task queue"):
        TempoConfig(app="orders", rules_task_queue=name)


def test_default_concurrency_follows_the_workload():
    config = TempoConfig(app="orders", queues={"slow": QueueConfig(max_concurrent=3)})
    assert [config.concurrency(name, 4) for name in (GENERAL, CPU_BOUND, MEM_BOUND, "slow", "other")] == [
        100,
        4,
        2,
        3,
        100,
    ]
    assert TempoConfig(app="orders", rules_task_queue=GENERAL).concurrency(GENERAL, 4) == 100


class Busy(Several):
    def evaluate(self, facts: dict[str, Any]) -> Evaluation:
        msg = "no rules process became free"
        raise EngineBusyError(msg)


def test_an_engine_without_capacity_fails_the_pass_and_not_the_rules():
    catalog = Catalog([FactType("input.app.order")], [TaskType("task.app.ask", mode="sync")], [])
    case = Case(Busy(), catalog=catalog)
    with pytest.raises(EngineBusyError):
        case.input({"status": "open"}, "input.app.order")
