"""Versioned workers on a real server: pinning, hotfix, rollout and what an application sees of other builds.

The time-skipping test server has no Worker Versioning, so these need the development server.
"""

import asyncio
import dataclasses
import shutil
from contextlib import asynccontextmanager
from pathlib import Path

import pytest
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider
from temporalio.api.workflowservice.v1 import (
    SetWorkerDeploymentCurrentVersionRequest,
    SetWorkerDeploymentRampingVersionRequest,
)
from temporalio.client import Client, WorkflowExecutionStatus
from temporalio.service import RPCError
from temporalio.testing import WorkflowEnvironment

from operations_support import searched, until
from regosaga import InvalidFactError, load_data
from support import BUILT, CATALOG, CONFIG, ENGINE, RULES, SECRET, order, real_server, write_manifest
from temposaga.adapters.connectors.rules import RegoEngine
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.history import read_history
from temposaga.adapters.temporal.operations import Operations
from temposaga.adapters.temporal.runtime import Sessions, worker
from temposaga.app.evaluation.processor import Processor
from temposaga.app.facts.catalog import Catalog, Operation
from temposaga.compat import control_digest

pytestmark = pytest.mark.real_server
DEPLOYMENT = "rulesaga"


SESSION_QUEUES = ("general", "cpu-bound")  # what a node without the task queues serves


class Provider(PaymentProvider):
    """Records which worker's adapter was called."""

    def __init__(self) -> None:
        super().__init__()
        self.called: list[tuple[str, str]] = []

    async def submit(self, ctx):
        self.called.append(("submit", ctx.session_id))
        return await super().submit(ctx)

    async def cancel(self, ctx):
        self.called.append(("cancel", ctx.session_id))
        return await super().cancel(ctx)


def built(tmp_path: Path, name: str, *, edit: bool = False) -> RegoEngine:
    """A build of the example application; `edit` changes a rule, so that it is another build."""
    rules = shutil.copytree(RULES, tmp_path / name, ignore=shutil.ignore_patterns("__pycache__"))
    if edit:
        path = rules / "payment" / "rules" / "collection.rego"
        path.write_text(path.read_text() + "\n# another release\n")
    write_manifest(rules, {**BUILT, "inputs": ENGINE.inputs})
    return RegoEngine(rules, processes=1, data=load_data(rules))


def serving(client, engine: RegoEngine, provider: Provider):
    connectors = {"task.payment.charge": provider, "task.approval.review": ApprovalDesk()}
    return worker(client, Activities(Processor(CATALOG, engine), connectors, SECRET), CONFIG)


async def _set(call) -> None:
    """The server learns about a version a moment after its first worker polls."""

    async def done():
        try:
            await call()
        except RPCError:
            return False
        return True

    await until(done)


async def make_current(client, build: str, deployment: str = DEPLOYMENT) -> None:
    request = SetWorkerDeploymentCurrentVersionRequest(
        namespace=client.namespace, deployment_name=deployment, build_id=build
    )
    await _set(lambda: client.workflow_service.set_worker_deployment_current_version(request))


async def ramp(client, build: str, percentage: int) -> None:
    request = SetWorkerDeploymentRampingVersionRequest(
        namespace=client.namespace, deployment_name=DEPLOYMENT, build_id=build, percentage=percentage
    )
    await _set(lambda: client.workflow_service.set_worker_deployment_ramping_version(request))


@asynccontextmanager
async def released(client, engine: RegoEngine, provider: Provider):
    """A worker whose build is the current one."""
    async with serving(client, engine, provider):
        await make_current(client, str(engine.build))
        await make_current(client, control_digest(), f"{DEPLOYMENT}-control")
        yield


async def another(client) -> Client:
    """A connection of its own, as a second release has: one connection takes one control worker per build."""
    return await Client.connect(client.service_client.config.target_host, namespace=client.namespace)


async def pinned(sessions: Sessions, session_id: str) -> str:
    """Wait until a worker took the session; its Build ID."""

    async def taken():
        return await sessions.build_id_of(session_id)

    return await until(taken)


async def asked(provider: Provider, op: str, session_id: str) -> None:
    async def check():
        return (op, session_id) in provider.called

    await until(check)


def placed(order_id: str, status: str = "open") -> dict:
    return {**order(status=status), "order_id": order_id}


def test_open_session_stays_on_its_version_after_a_new_one_is_current(tmp_path):
    old, new = built(tmp_path, "old"), built(tmp_path, "new", edit=True)
    first, second = Provider(), Provider()

    async def scenario():
        async with real_server() as client, released(client, old, first):
            sessions = Sessions(client, CONFIG)
            await sessions.send_input("o1", "input.order.details", placed("o1"))
            await asked(first, "submit", "o1")
            async with released(await another(client), new, second):
                await sessions.send_input("o2", "input.order.details", placed("o2"))
                await asked(second, "submit", "o2")
                await sessions.send_input("o1", "input.order.details", placed("o1", "cancelled"))
                await asked(first, "cancel", "o1")

                assert await pinned(sessions, "o1") == old.build
                assert await pinned(sessions, "o2") == new.build
                assert ("cancel", "o1") not in second.called

                operations = Operations(client, CATALOG, CONFIG, inputs=(), build=new.build)
                await searched(operations, [f"build:{old.build}"], 1)
                held = await operations.search([f"build:{old.build}"])
                assert [item["session_id"] for item in held["items"]] == ["o1"]
                assert (await operations.stop("task.payment.charge", actor="ana"))["readable"]

    asyncio.run(asyncio.wait_for(scenario(), 120))


def test_hotfixed_adapter_runs_for_an_old_session_under_the_same_build_id(tmp_path):
    engine = built(tmp_path, "app")
    broken, fixed = Provider(), Provider()

    async def scenario():
        async with real_server() as client:
            sessions = Sessions(client, CONFIG)
            async with released(client, engine, broken):
                await sessions.send_input("o1", "input.order.details", placed("o1"))
                await asked(broken, "submit", "o1")
                fixed.charges = broken.charges  # the party's books are the same for both images
            async with serving(client, engine, fixed):
                await sessions.send_input("o1", "input.order.details", placed("o1", "cancelled"))
                await asked(fixed, "cancel", "o1")
                assert await pinned(sessions, "o1") == engine.build

    asyncio.run(asyncio.wait_for(scenario(), 120))


def test_ramped_version_receives_only_new_sessions(tmp_path):
    old, new = built(tmp_path, "old"), built(tmp_path, "new", edit=True)
    first, second = Provider(), Provider()

    async def scenario():
        async with real_server() as client, released(client, old, first):
            sessions = Sessions(client, CONFIG)
            await sessions.send_input("o1", "input.order.details", placed("o1"))
            await asked(first, "submit", "o1")
            async with serving(await another(client), new, second):
                await ramp(client, str(new.build), 100)
                await asyncio.sleep(2)  # task queues learn about the ramp a moment later
                await sessions.send_input("o2", "input.order.details", placed("o2"))
                await asked(second, "submit", "o2")
                await sessions.send_input("o1", "input.order.details", placed("o1", "cancelled"))
                await asked(first, "cancel", "o1")
                assert await pinned(sessions, "o1") == old.build

    asyncio.run(asyncio.wait_for(scenario(), 120))


def test_continue_as_new_keeps_the_pin(tmp_path):
    old, new = built(tmp_path, "old"), built(tmp_path, "new", edit=True)
    first, second = Provider(), Provider()
    short_history = ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=40"]

    async def scenario():
        async with await WorkflowEnvironment.start_local(
            dev_server_log_level="never", dev_server_extra_args=short_history
        ) as env:
            client, sessions = env.client, Sessions(env.client, CONFIG)
            async with released(client, old, first):
                await sessions.send_input("o1", "input.order.details", placed("o1"))
                await asked(first, "submit", "o1")
                handle = client.get_workflow_handle("o1")
                started = (await handle.describe()).run_id
                async with released(await another(client), new, second):

                    async def renewed():
                        await sessions.send_input("o1", "input.order.details", placed("o1"))
                        return (await handle.describe()).run_id != started

                    await until(renewed)
                    await sessions.send_input("o1", "input.order.details", placed("o1", "cancelled"))
                    await asked(first, "cancel", "o1")
                    assert await pinned(sessions, "o1") == old.build
                    assert not second.called

    asyncio.run(asyncio.wait_for(scenario(), 120))


def test_finished_session_is_readable_with_its_workers_gone(tmp_path):
    engine = built(tmp_path, "app")
    provider = Provider()

    async def scenario():
        async with real_server() as client:
            sessions = Sessions(client, CONFIG)
            async with released(client, engine, provider):
                await sessions.send_input("o1", "input.order.details", placed("o1"))
                await asked(provider, "submit", "o1")
                await sessions.send_input("o1", "input.order.details", placed("o1", "cancelled"))

                async def completed():
                    found = await client.get_workflow_handle("o1").describe()
                    return found.status is WorkflowExecutionStatus.COMPLETED

                await until(completed, timeout=150)

            state = await sessions.state("o1")
            assert (state["completed"], state["goal"]) == (True, "goal.order.cancelled")
            shown = await Operations(client, CATALOG, CONFIG, inputs=()).state("o1")
            assert (shown["build"], shown["missing"]) == (engine.build, {})

    asyncio.run(asyncio.wait_for(scenario(), 200))


def test_newer_api_neither_refuses_data_of_an_older_session_nor_fails_to_show_it(tmp_path):
    engine = built(tmp_path, "app")
    provider = Provider()
    changed = Catalog([], [], [])  # a release that no longer has these facts and tasks

    async def scenario():
        async with real_server() as client, released(client, engine, provider):
            newer = Operations(client, changed, CONFIG, inputs=(), build="another-build")
            await Sessions(client, CONFIG).send_input("o1", "input.order.details", placed("o1"))
            await asked(provider, "submit", "o1")
            await pinned(newer.sessions, "o1")

            await newer.send_input("o1", "input.order.details", placed("o1", "cancelled"))
            await asked(provider, "cancel", "o1")
            shown = await newer.state("o1")
            assert "task.payment.charge" in shown["missing"]["facts"]
            assert (shown["build"], shown["facts"]) == (engine.build, None)
            with pytest.raises(InvalidFactError):  # a new session is checked against this catalog
                await newer.send_input("o2", "input.order.details", placed("o2"))

    asyncio.run(asyncio.wait_for(scenario(), 120))


def test_a_queue_worker_of_another_build_does_not_take_a_pinned_call(tmp_path):
    old, new = built(tmp_path, "old"), built(tmp_path, "new", edit=True)
    first, second = Provider(), Provider()
    charge = dataclasses.replace(
        CATALOG.tasks["task.payment.charge"],
        task_queue="payments",
        operations={"cancel": Operation(schedule_to_start=3, task_queue="payments")},
    )
    tasks = [charge if t.name == charge.name else t for t in CATALOG.tasks.values()]
    catalog = Catalog(list(CATALOG.facts.values()), tasks, list(CATALOG.goals.values()), CATALOG.data_models)
    catalog.tags, catalog.tag_owners = CATALOG.tags, CATALOG.tag_owners

    def of(engine: RegoEngine, provider: Provider) -> Activities:
        connectors = {"task.payment.charge": provider, "task.approval.review": ApprovalDesk()}
        return Activities(Processor(catalog, engine), connectors, SECRET)

    async def scenario():
        async with real_server() as client:
            sessions = Sessions(client, CONFIG)
            old_payments = worker(await another(client), of(old, first), CONFIG, queues=["payments"])
            async with worker(client, of(old, first), CONFIG, queues=SESSION_QUEUES):
                async with old_payments:
                    await make_current(client, str(old.build))
                    await make_current(client, control_digest(), f"{DEPLOYMENT}-control")
                    await sessions.send_input("o1", "input.order.details", placed("o1"))
                    await asked(first, "submit", "o1")
                other = await another(client)
                async with (
                    worker(other, of(new, second), CONFIG, queues=SESSION_QUEUES),
                    worker(await another(client), of(new, second), CONFIG, queues=["payments"]),
                ):
                    await make_current(client, str(new.build))
                    await sessions.send_input("o1", "input.order.details", placed("o1", "cancelled"))

                    async def not_taken():
                        entries, _ = await read_history(client, "o1")
                        return any(e.get("op") == "cancel" and e.get("status") == "not_sent" for e in entries)

                    await until(not_taken)
                    assert ("cancel", "o1") not in second.called
                    async with worker(await another(client), of(old, first), CONFIG, queues=["payments"]):
                        await asked(first, "cancel", "o1")

    asyncio.run(asyncio.wait_for(scenario(), 120))


def test_a_versioned_session_completes_with_rules_and_tasks_on_nodes_of_their_own(tmp_path):
    engine, provider = built(tmp_path, "one"), Provider()

    def node(engine: RegoEngine) -> Activities:
        connectors = {"task.payment.charge": provider, "task.approval.review": ApprovalDesk()}
        return Activities(Processor(CATALOG, engine), connectors, SECRET)

    async def scenario():
        async with real_server() as client:
            operations = Operations(client, CATALOG, CONFIG, inputs=(), build=engine.build)
            async with (
                worker(client, node(engine), CONFIG, queues=["general"]),
                worker(await another(client), node(engine), CONFIG, queues=["cpu-bound"]),
            ):
                await make_current(client, str(engine.build))
                await make_current(client, control_digest(), f"{DEPLOYMENT}-control")
                await Sessions(client, CONFIG).send_input("o1", "input.order.details", placed("o1"))
                await asked(provider, "submit", "o1")

                async def both_served():
                    queues = (await operations.system())["queues"]
                    return all(queues[name]["activity"]["workers"] for name in ("general", "cpu-bound"))

                await until(both_served)

    asyncio.run(asyncio.wait_for(scenario(), 120))


def test_a_queue_without_a_worker_is_shown_as_one():
    async def scenario():
        async with real_server() as client:
            queues = (await Operations(client, CATALOG, CONFIG, inputs=()).system())["queues"]

            assert queues["cpu-bound"]["activity"]["workers"] == []

    asyncio.run(asyncio.wait_for(scenario(), 60))
