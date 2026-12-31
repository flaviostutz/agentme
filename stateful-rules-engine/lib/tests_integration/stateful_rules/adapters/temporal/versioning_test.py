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
from stateful_rules.adapters.connectors.rego.engine import RegoEngine, write_manifest
from stateful_rules.adapters.temporal.activities import Activities
from stateful_rules.adapters.temporal.history import read_history
from stateful_rules.adapters.temporal.operations import Operations
from stateful_rules.adapters.temporal.runtime import Sessions, activity_worker, worker
from stateful_rules.app.evaluation.processor import Processor
from stateful_rules.app.facts.catalog import Catalog, Operation
from stateful_rules.app.facts.naming import InvalidFactError
from stateful_rules.compat import control_digest
from support import BUILT, CATALOG, ENGINE, RULES, SECRET, order, real_server

pytestmark = pytest.mark.real_server
DEPLOYMENT = "stateful-rules"


class Provider(PaymentProvider):
    """Records which worker's adapter was called."""

    def __init__(self) -> None:
        super().__init__()
        self.called: list[tuple[str, str]] = []

    async def invoke(self, ctx):
        self.called.append(("invoke", ctx.session_id))
        return await super().invoke(ctx)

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
    return RegoEngine(rules, processes=1)


def serving(client, engine: RegoEngine, provider: Provider):
    connectors = {"task.payment.charge": provider, "task.approval.review": ApprovalDesk()}
    return worker(client, Activities(Processor(CATALOG, engine), connectors, SECRET))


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
            sessions = Sessions(client)
            await sessions.send_input("o1", "input.order.details", placed("o1"))
            await asked(first, "invoke", "o1")
            async with released(await another(client), new, second):
                await sessions.send_input("o2", "input.order.details", placed("o2"))
                await asked(second, "invoke", "o2")
                await sessions.send_input("o1", "input.order.details", placed("o1", "cancelled"))
                await asked(first, "cancel", "o1")

                assert await pinned(sessions, "o1") == old.build
                assert await pinned(sessions, "o2") == new.build
                assert ("cancel", "o1") not in second.called

                operations = Operations(client, CATALOG, inputs=(), build=new.build)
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
            sessions = Sessions(client)
            async with released(client, engine, broken):
                await sessions.send_input("o1", "input.order.details", placed("o1"))
                await asked(broken, "invoke", "o1")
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
            sessions = Sessions(client)
            await sessions.send_input("o1", "input.order.details", placed("o1"))
            await asked(first, "invoke", "o1")
            async with serving(await another(client), new, second):
                await ramp(client, str(new.build), 100)
                await asyncio.sleep(2)  # task queues learn about the ramp a moment later
                await sessions.send_input("o2", "input.order.details", placed("o2"))
                await asked(second, "invoke", "o2")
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
            client, sessions = env.client, Sessions(env.client)
            async with released(client, old, first):
                await sessions.send_input("o1", "input.order.details", placed("o1"))
                await asked(first, "invoke", "o1")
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
            sessions = Sessions(client)
            async with released(client, engine, provider):
                await sessions.send_input("o1", "input.order.details", placed("o1"))
                await asked(provider, "invoke", "o1")
                await sessions.send_input("o1", "input.order.details", placed("o1", "cancelled"))

                async def completed():
                    found = await client.get_workflow_handle("o1").describe()
                    return found.status is WorkflowExecutionStatus.COMPLETED

                await until(completed, timeout=150)

            state = await sessions.state("o1")
            assert (state["completed"], state["goal"]) == (True, "goal.order.cancelled")
            shown = await Operations(client, CATALOG, inputs=()).state("o1")
            assert (shown["build"], shown["missing"]) == (engine.build, {})

    asyncio.run(asyncio.wait_for(scenario(), 200))


def test_newer_api_neither_refuses_data_of_an_older_session_nor_fails_to_show_it(tmp_path):
    engine = built(tmp_path, "app")
    provider = Provider()
    changed = Catalog([], [], [])  # a release that no longer has these facts and tasks

    async def scenario():
        async with real_server() as client, released(client, engine, provider):
            newer = Operations(client, changed, inputs=(), build="another-build")
            await Sessions(client).send_input("o1", "input.order.details", placed("o1"))
            await asked(provider, "invoke", "o1")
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
        operations={"cancel": Operation(schedule_to_start=3)},
    )
    tasks = [charge if t.name == charge.name else t for t in CATALOG.tasks.values()]
    catalog = Catalog(list(CATALOG.facts.values()), tasks, list(CATALOG.goals.values()))
    catalog.tags, catalog.tag_owners = CATALOG.tags, CATALOG.tag_owners

    def of(engine: RegoEngine, provider: Provider) -> Activities:
        connectors = {"task.payment.charge": provider, "task.approval.review": ApprovalDesk()}
        return Activities(Processor(catalog, engine), connectors, SECRET)

    async def scenario():
        async with real_server() as client:
            sessions = Sessions(client)
            old_payments = activity_worker(client, of(old, first), task_queue="payments")
            async with worker(client, of(old, first)):
                async with old_payments:
                    await make_current(client, str(old.build))
                    await make_current(client, control_digest(), f"{DEPLOYMENT}-control")
                    await sessions.send_input("o1", "input.order.details", placed("o1"))
                    await asked(first, "invoke", "o1")
                other = await another(client)
                async with (
                    worker(other, of(new, second)),
                    activity_worker(other, of(new, second), task_queue="payments"),
                ):
                    await make_current(client, str(new.build))
                    await sessions.send_input("o1", "input.order.details", placed("o1", "cancelled"))

                    async def not_taken():
                        entries, _ = await read_history(client, "o1")
                        return any(e.get("op") == "cancel" and e.get("outcome") == "not_sent" for e in entries)

                    await until(not_taken)
                    assert ("cancel", "o1") not in second.called
                    async with activity_worker(await another(client), of(old, first), task_queue="payments"):
                        await asked(first, "cancel", "o1")

    asyncio.run(asyncio.wait_for(scenario(), 120))
