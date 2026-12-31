"""Worker and client helpers."""

import asyncio
import json
import logging
import os
import re
import time
import uuid
from collections.abc import Callable, Iterable, Mapping
from contextlib import AbstractAsyncContextManager, nullcontext
from datetime import timedelta
from typing import TYPE_CHECKING, Any, TypeVar

from temporalio.client import (
    Client,
    WorkflowExecutionStatus,
    WorkflowFailureError,
    WorkflowQueryRejectedError,
)
from temporalio.common import (
    QueryRejectCondition,
    VersioningBehavior,
    WorkerDeploymentVersion,
    WorkflowIDReusePolicy,
)
from temporalio.exceptions import WorkflowAlreadyStartedError
from temporalio.runtime import OpenTelemetryConfig, Runtime, TelemetryConfig
from temporalio.service import RPCError, RPCStatusCode
from temporalio.worker import Worker, WorkerDeploymentConfig

from stateful_rules.adapters.temporal.activities import Activities
from stateful_rules.adapters.temporal.control import ControlActivities, ControlWorkflow, Stops, control_queue
from stateful_rules.adapters.temporal.search import ensure_search_attributes
from stateful_rules.adapters.temporal.workflow import WORKFLOW_NAME, SessionWorkflow
from stateful_rules.app.evaluation.bounds import bounded
from stateful_rules.app.evaluation.compare import Listing, compare, session_of
from stateful_rules.app.evaluation.loop import BATCH_BYTES
from stateful_rules.app.evaluation.monitor import summary
from stateful_rules.app.evaluation.processor import new_state
from stateful_rules.app.facts.catalog import Catalog
from stateful_rules.app.facts.naming import InvalidFactError, check_item_id
from stateful_rules.app.operations.labels import check_tag
from stateful_rules.compat import control_digest

if TYPE_CHECKING:
    from stateful_rules.app.saga.contract import Effect

LOG = logging.getLogger(__name__)
TASK_QUEUE = "stateful-rules"
# the log of a running call travels with its heartbeats: send it soon, for it is what a timeout leaves behind
HEARTBEAT_EVERY = timedelta(seconds=1)
LATE = ".late"  # suffix of the session that holds events whose own session is gone
NEWS = ("applied", "not_applied", "refused")  # answers that may contradict how a session ended
PARALLEL_READS = 20
UNVERSIONED_STAGES = re.compile(r"(sbx|dev|tst)(-[a-z0-9]+)*")  # where the `STAGE` variable allows it
# Temporal ends a session whose history passes 50 MB, and each batch of waiting events adds the state to it
# twice: with more than this queued or recorded, a session takes no other input for the moment
BACKLOG_BYTES = 5_000_000
LARGE_BYTES = 16_000  # larger events go one by one; a larger party reply is stripped when there is no room
T = TypeVar("T")


class SessionClosedError(Exception):
    """The event targets a completed session and was rejected."""


class SessionBusyError(Exception):
    """The session has too much waiting to take an input now: send it again later, with the same id."""


class SessionNotFoundError(Exception):
    """No such session."""


class SessionWorker(Worker):
    """A worker that first makes sure sessions can be labelled, with a second one for the control queue."""

    search_client: Client | None = None
    control: Worker | None = None

    async def run(self) -> None:
        """Serve until shut down."""
        await self._ensure()
        serving = [super().run()] + ([self.control.run()] if self.control else [])
        await asyncio.gather(*serving)

    async def shutdown(self) -> None:
        """Stop both workers."""
        stopping = [super().shutdown()] + ([self.control.shutdown()] if self.control else [])
        await asyncio.gather(*stopping)

    async def __aenter__(self) -> Worker:
        """Start serving; raises when the search attributes cannot be used."""
        await self._ensure()
        return await super().__aenter__()

    async def _ensure(self) -> None:
        if self.search_client is not None:
            await ensure_search_attributes(self.search_client)


def worker(  # noqa: PLR0913 - keyword arguments of the public API
    client: Client,
    activities: Activities,
    *,
    task_queue: str = TASK_QUEUE,
    search_attributes: bool = True,
    deployment: str = "",
    versioned: bool = True,
) -> Worker:
    """Build a worker that serves sessions and the control workflow.

    Workers are versioned: the session worker takes the build of `manifest.json` as its Temporal Build ID
    and its sessions stay pinned to it; the control worker has a Build ID of its own and its workflow moves
    to the current one. Both deployments, `deployment` (default: the task queue) and `<deployment>-control`,
    need a current version before they get any work.

    `versioned=False` works only where the `STAGE` environment variable starts with sbx, dev or tst.
    `search_attributes=False` is for test servers without search; give the same to `Sessions`.
    """
    sessions, controls = _versions(activities, deployment or task_queue) if versioned else _unversioned()
    activities.stops = Stops(client, task_queue)
    control = ControlActivities(client)
    built = SessionWorker(
        client,
        task_queue=task_queue,
        workflows=[SessionWorkflow],
        activities=[activities.process, *activities.handlers()],
        deployment_config=sessions,
        default_heartbeat_throttle_interval=HEARTBEAT_EVERY,
        max_heartbeat_throttle_interval=HEARTBEAT_EVERY,
    )
    built.control = Worker(
        client,
        task_queue=control_queue(task_queue),
        workflows=[ControlWorkflow],
        activities=[control.list_sessions, control.signal_sessions],
        deployment_config=controls,
    )
    built.search_client = client if search_attributes else None
    return built


def activity_worker(  # noqa: PLR0913 - keyword arguments of the public API
    client: Client,
    activities: Activities,
    *,
    task_queue: str,
    sessions_queue: str = TASK_QUEUE,
    deployment: str = "",
    versioned: bool = True,
) -> Worker:
    """Build a worker for the calls of the task types that declare this `task_queue`.

    It must run next to `worker`, from the same build and with the same `deployment`, so that pinned
    sessions reach it: a call that no worker of their build takes is not sent. `sessions_queue` is the
    `task_queue` of `worker`, where the stops of operators are kept.
    """
    handlers = activities.handlers(task_queue)
    if not handlers or task_queue in (sessions_queue, control_queue(sessions_queue)):
        msg = f"no task type declares the task queue {task_queue!r}, or the sessions use it"
        raise ValueError(msg)
    sessions, _ = _versions(activities, deployment or sessions_queue) if versioned else _unversioned()
    activities.stops = Stops(client, sessions_queue)
    return Worker(
        client,
        task_queue=task_queue,
        activities=handlers,
        deployment_config=sessions,
        default_heartbeat_throttle_interval=HEARTBEAT_EVERY,
        max_heartbeat_throttle_interval=HEARTBEAT_EVERY,
    )


def telemetry(url: str, **options: Any) -> Runtime:
    """A Temporal runtime that pushes the SDK's metrics to an OpenTelemetry collector.

    Connect workers with `Client.connect(..., runtime=telemetry("http://collector:4317"))`. Activity
    metrics carry `activity_type`, which names task type and operation. For OTLP over HTTP give the full
    URL and `http=True`. `options` are those of `temporalio.runtime.OpenTelemetryConfig`.
    """
    return Runtime(telemetry=TelemetryConfig(metrics=OpenTelemetryConfig(url=url, **options)))


def _versions(activities: Activities, deployment: str) -> tuple[WorkerDeploymentConfig, WorkerDeploymentConfig]:
    """Versioning of the session worker and of the control worker."""
    if "." in deployment:
        msg = f"a deployment name cannot contain a dot: {deployment}"
        raise ValueError(msg)
    build = getattr(activities.processor.engine, "build", None)
    if not build:
        msg = "a versioned worker needs a built application: run `stateful-rules build`"
        raise RuntimeError(msg)
    LOG.info("deployment %s runs build %s, control build %s", deployment, build, control_digest())

    def config(name: str, build_id: str, behavior: VersioningBehavior) -> WorkerDeploymentConfig:
        version = WorkerDeploymentVersion(name, build_id)
        return WorkerDeploymentConfig(version=version, use_worker_versioning=True, default_versioning_behavior=behavior)

    return (
        config(deployment, build, VersioningBehavior.PINNED),
        config(f"{deployment}-control", control_digest(), VersioningBehavior.AUTO_UPGRADE),
    )


def _unversioned() -> tuple[None, None]:
    stage = os.environ.get("STAGE", "")
    if not UNVERSIONED_STAGES.fullmatch(stage):
        msg = f"STAGE is {stage!r}: workers must be versioned unless it starts with sbx, dev or tst"
        raise RuntimeError(msg)
    return None, None


def _sized(event: dict[str, Any]) -> dict[str, Any]:
    """An event that a session can take. An effect is never refused because its reply is too large."""
    event = bounded(event)
    if len(json.dumps(event)) <= BATCH_BYTES:
        return event
    if event.get("kind") == "outcome":
        return {**event, "data": None, "unreadable": f"reply larger than {BATCH_BYTES} bytes"}
    msg = f"event larger than {BATCH_BYTES} bytes: store the body elsewhere and send a reference"
    raise InvalidFactError(msg)


def _recorded(state: dict[str, Any], event: dict[str, Any]) -> bool:
    """Tell whether a session already has this event, or what it says about an effect."""
    if event["id"] in state["seen"]:
        return True
    key = str(event.get("instance", ""))
    instance = state["instances"].get(key.removesuffix(".undo"))
    if instance is None:
        return False
    kind = f"undo_{event['outcome']}" if key.endswith(".undo") else event["outcome"]
    return any(entry["kind"] == kind and entry.get("ref") == event.get("ref") for entry in instance["evidence"])


def _check(session_id: str) -> None:
    check_item_id(session_id.removesuffix(LATE))


class Sessions:
    """Sends events to sessions and reads their state."""

    def __init__(
        self,
        client: Client,
        *,
        task_queue: str = TASK_QUEUE,
        search_attributes: bool = True,
        pass_timeout: int = 60,
    ) -> None:
        """`pass_timeout` limits one processing pass, in seconds; connector calls follow their task type."""
        self.client = client
        self.task_queue = task_queue
        self._large = asyncio.Lock()  # large events go one by one, or all would see the same room
        self.options = {
            "search_attributes": search_attributes,
            "pass_timeout": pass_timeout,
        }

    async def send_input(  # noqa: PLR0913 - keyword arguments of the public API
        self,
        session_id: str,
        name: str,
        value: Any,
        *,
        event_id: str | None = None,
        sequence: int | None = None,
        tags: Mapping[str, str] | None = None,
    ) -> str:
        """Record an input fact, starting the session when it does not exist. Returns the event id.

        Give `sequence` (a version number of the source) when values can arrive out of order:
        a value that is not newer than the stored one is ignored. `tags` are labels to search by.
        """
        check_item_id(session_id)
        event_id = check_item_id(event_id or uuid.uuid4().hex)
        event = {"id": event_id, "kind": "input", "name": name, "value": value, "sequence": sequence}
        for key, tag in (tags or {}).items():
            check_tag(key, tag)
        event |= {"tags": dict(tags)} if tags else {}
        event = _sized(event)
        async with self._gate(event):
            event = await self._admit(session_id, event)
            try:
                await self._start(session_id, event, {}, WorkflowIDReusePolicy.REJECT_DUPLICATE)
            except WorkflowAlreadyStartedError as error:
                raise SessionClosedError(session_id) from error
        return event_id

    async def _start(
        self, session_id: str, event: dict[str, Any], carried: dict[str, Any], policy: WorkflowIDReusePolicy
    ) -> None:
        """Signal the running session, or start it with this event as its first one."""
        await self.client.start_workflow(
            WORKFLOW_NAME,
            {"session_id": session_id, **self.options, **carried},
            id=session_id,
            task_queue=self.task_queue,
            id_reuse_policy=policy,
            start_signal="event",
            start_signal_args=[event],
            rpc_timeout=timedelta(seconds=10),
        )

    async def send(self, session_id: str, event: dict[str, Any]) -> str:
        """Deliver a reply or operator event. Returns the event id.

        A completed session is never opened again. An effect or a failure (such as a bounced payment)
        that it has not recorded goes to the session `<id>.late`, which holds it as an issue for a person.
        Everything else is rejected.
        """
        _check(session_id)
        event = _sized({**event, "id": event.get("id") or uuid.uuid4().hex})
        try:
            async with self._gate(event):
                event = await self._admit(session_id, event)
                await self.client.get_workflow_handle(session_id).signal("event", event)
        except RPCError as error:
            if error.status is not RPCStatusCode.NOT_FOUND:
                raise
            news = event.get("outcome") in NEWS or event.get("compared")
            if event.get("kind") != "outcome" or not news:
                raise SessionClosedError(session_id) from error
            await self._late(session_id, event)
        return event["id"]

    def _gate(self, event: dict[str, Any]) -> AbstractAsyncContextManager[Any]:
        return self._large if len(json.dumps(event)) > LARGE_BYTES else nullcontext()

    async def _admit(self, session_id: str, event: dict[str, Any]) -> dict[str, Any]:
        """The event as a busy session can take it; raises SessionBusyError to have it sent again.

        Every input is checked, since small ones add up too. A party's report is never refused: a large
        one goes without its data, which is then reported. Operator actions are small and always pass.
        """
        size = len(json.dumps(event))
        if event.get("kind") != "input" and (event.get("kind") != "outcome" or size <= LARGE_BYTES):
            return event
        try:
            found = await self.client.get_workflow_handle(session_id).describe()
        except RPCError as error:
            if error.status is RPCStatusCode.NOT_FOUND:
                return event
            raise
        recorded = found.raw_description.workflow_execution_info.history_size_bytes
        if found.status is not WorkflowExecutionStatus.RUNNING or recorded + size <= BACKLOG_BYTES:
            return event
        if event.get("kind") == "outcome":
            return {**event, "data": None, "unreadable": "session busy: reply data not stored"}
        raise SessionBusyError(session_id)

    async def _late(self, session_id: str, event: dict[str, Any]) -> None:
        """Keep what arrived for a session that is over, unless it already knows it."""
        base = session_id.removesuffix(LATE)
        ended = await self._saved(session_id)
        if ended and _recorded(ended, event):
            return
        if ended is None:
            LOG.error("late answer for a session whose state is gone: %s", base)
        else:
            LOG.warning("late answer for a completed session: %s", base)
        held = ended if session_id.endswith(LATE) else await self._saved(base + LATE)
        if held and _recorded(held, event):
            return
        # sealed: no rules run, it only holds the issue and completes when an operator resolves it
        state = held or {**new_state(base), "sealed": True}
        # signals the session that holds late events when it runs, else starts it
        await self._start(base + LATE, event, {"state": state}, WorkflowIDReusePolicy.ALLOW_DUPLICATE)

    async def _saved(self, session_id: str) -> dict[str, Any] | None:
        """State a completed session ended with, read without its workers; None when there is none."""
        try:
            found = await self.client.get_workflow_handle(session_id).describe()
            if found.status is not WorkflowExecutionStatus.COMPLETED:
                return None
            ended = self.client.get_workflow_handle(session_id, run_id=found.run_id)
            return (await ended.result(follow_runs=False))["carried"]["state"]
        except RPCError as error:
            if error.status is not RPCStatusCode.NOT_FOUND:
                raise
        except WorkflowFailureError:
            pass
        return None

    async def build_id_of(self, session_id: str) -> str | None:
        """Build ID a session is pinned to, to convert data into the format its workers expect.

        None for an unversioned session and for one that no worker has taken yet.
        """
        _check(session_id)
        try:
            found = await self.client.get_workflow_handle(session_id).describe()
        except RPCError as error:
            if error.status is RPCStatusCode.NOT_FOUND:
                raise SessionNotFoundError(session_id) from error
            raise
        return found.raw_description.workflow_execution_info.versioning_info.deployment_version.build_id or None

    async def state(self, session_id: str) -> dict[str, Any]:
        """State of a running or retained session."""
        state = await self._query(session_id)
        if state is None:
            raise SessionNotFoundError(session_id)
        return state

    async def _query(self, session_id: str) -> dict[str, Any] | None:
        """State of a session; None before its first pass.

        A completed one is read from its saved result: the workers of its build may be gone.
        """
        _check(session_id)
        handle = self.client.get_workflow_handle(session_id)
        try:
            try:
                return await handle.query("state", reject_condition=QueryRejectCondition.NOT_OPEN)
            except WorkflowQueryRejectedError:
                if (saved := await self._saved(session_id)) is not None:
                    return saved
                return await handle.query("state")  # closed without a result, as when terminated
        except RPCError as error:
            if error.status is RPCStatusCode.NOT_FOUND:
                raise SessionNotFoundError(session_id) from error
            raise

    async def running(self) -> list[str]:
        """Ids of running sessions."""
        query = f"WorkflowType='{WORKFLOW_NAME}' AND ExecutionStatus='Running'"
        return [item.id async for item in self.client.list_workflows(query)]

    async def _each(self, action: Callable[[str], Any], among: Iterable[str] | None = None) -> list[Any]:
        """Run an action on every running session, or on the given ones; those that closed are left out."""
        slots = asyncio.Semaphore(PARALLEL_READS)

        async def one(session_id: str) -> Any:
            async with slots:
                try:
                    return await action(session_id)
                except (SessionNotFoundError, SessionClosedError):
                    return None

        chosen = await self.running() if among is None else among
        found = await asyncio.gather(*(one(session_id) for session_id in chosen))
        return [item for item in found if item is not None]

    async def read(self, view: Callable[[dict[str, Any]], dict[str, Any]]) -> list[dict[str, Any]]:
        """Apply a read-only view to the state of every running session."""

        async def one(session_id: str) -> dict[str, Any]:
            # a session that waits for its first pass is listed too, otherwise nobody would notice it
            state = await self._query(session_id) or new_state(session_id.removesuffix(LATE))
            return {"session_id": session_id, **view(state)}

        return await self._each(one)

    async def summaries(self, catalog: Catalog, now: int) -> list[dict[str, Any]]:
        """Summary of every running session, for stuck detection and metrics."""

        def view(state: dict[str, Any]) -> dict[str, Any]:
            try:
                return summary(state, catalog, now)
            except KeyError as error:  # one session must not hide all others
                problem = f"cannot be read with this catalog: {error}"
                return {**summary({**new_state("s"), "goal": state["goal"]}, catalog, now), "stuck": [problem]}

        return await self.read(view)

    async def compare(self, connectors: Mapping[str, Any], catalog: Catalog, since: int) -> dict[str, Any]:
        """Compare the lists of all parties that have one with every session that they or we know.

        Sends each difference to its session, which handles it or raises an issue. Safe to repeat.
        """
        types = frozenset(name for name, connector in connectors.items() if hasattr(connector, "list_effects"))
        listing = Listing(types, since, int(time.time()))
        lists = await asyncio.gather(*(connectors[name].list_effects(since) for name in sorted(types)))
        by_session: dict[str, list[Effect]] = {}
        foreign = []
        for effect in (effect for effects in lists for effect in effects):
            session_id = session_of(effect.key)
            by_session.setdefault(session_id, []).append(effect) if session_id else foreign.append(effect.key)

        async def one(session_id: str) -> dict[str, Any] | None:
            effects = by_session.get(session_id, [])
            try:
                state = await self._query(session_id)
            except SessionNotFoundError:
                state = None
            state = state or new_state(session_id)
            events = compare(state, effects, catalog, listing)
            events = [event for event in events if event["id"] not in state["seen"]]
            for event in events:
                await self.send(session_id, event)
            told = [{k: event[k] for k in ("instance", "outcome", "ref", "detail")} for event in events]
            return {"session_id": session_id, "differences": told} if told else None

        running = {session_id for session_id in await self.running() if not session_id.endswith(LATE)}
        found = await self._each(one, sorted(running | set(by_session)))
        unlisted = sorted(set(catalog.tasks) - types)
        return {
            "effects": sum(map(len, lists)),
            "found": found,
            "foreign_keys": foreign,
            "types_without_list": unlisted,
        }

    async def replay(self, events: Iterable[dict[str, Any]], *, timeout: float = 60) -> dict[str, Any]:  # noqa: ASYNC109
        """Deliver events again after a restore: those of one session in order, each after the one before.

        An event has `session`, `name`, `value`, `event_id` and optionally `sequence`. The ids must be the
        original ones: an event the session already has is ignored.
        """
        by_session: dict[str, list[dict[str, Any]]] = {}
        for event in events:
            by_session.setdefault(event["session"], []).append(event)

        async def one(session_id: str) -> dict[str, Any]:
            for number, event in enumerate(by_session[session_id]):
                given = {"event_id": event["event_id"], "sequence": event.get("sequence")}
                try:
                    await self._patiently(session_id, event, given, timeout)
                    await self._processed(session_id, event["event_id"], timeout)
                except (SessionBusyError, SessionClosedError, InvalidFactError, TimeoutError) as error:
                    # later events must not overtake this one
                    problem = {"event_id": event["event_id"], "problem": type(error).__name__}
                    return {"session_id": session_id, "delivered": number, **problem}
            return {"session_id": session_id, "delivered": len(by_session[session_id])}

        found = await self._each(one, by_session)
        return {"delivered": sum(f["delivered"] for f in found), "problems": [f for f in found if "problem" in f]}

    async def _patiently(
        self,
        session_id: str,
        event: dict[str, Any],
        given: dict[str, Any],
        timeout: float,  # noqa: ASYNC109
    ) -> None:
        """Send an input, waiting while the session is busy."""
        end = time.monotonic() + timeout
        while True:
            try:
                await self.send_input(session_id, event["name"], event["value"], **given)
            except SessionBusyError:
                if time.monotonic() > end:
                    raise
                await asyncio.sleep(1)
            else:
                return

    async def _processed(self, session_id: str, event_id: str, timeout: float) -> None:  # noqa: ASYNC109
        end = time.monotonic() + timeout
        while True:
            state = await self._query(session_id)
            if state and event_id in state["seen"]:
                return
            if time.monotonic() > end:
                msg = f"{session_id} did not process {event_id}"
                raise TimeoutError(msg)
            await asyncio.sleep(0.1)

    async def check_all(self) -> int:
        """Ask every running session for a pass, for example to start a freeze. Returns how many."""
        return len(await self._each(lambda session_id: self.send(session_id, {"kind": "check"})))
