"""Worker and client helpers."""

import asyncio
import hashlib
import json
import logging
import os
import re
import time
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
from temporalio.runtime import Runtime
from temporalio.service import RPCError, RPCStatusCode
from temporalio.worker import Worker, WorkerDeploymentConfig

from regosaga import DEFAULT_ENGINE, InvalidFactError, check_item_id
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.config import GENERAL, TempoConfig, check_queue, serve
from temposaga.adapters.temporal.control import ControlActivities, ControlWorkflow, Stops
from temposaga.adapters.temporal.metrics import metrics_runtime
from temposaga.adapters.temporal.search import ensure_search_attributes
from temposaga.adapters.temporal.workflow import WORKFLOW_NAME, SessionWorkflow
from temposaga.app.evaluation.bounds import bounded
from temposaga.app.evaluation.compare import Listing, compare, session_of
from temposaga.app.evaluation.loop import BATCH_BYTES
from temposaga.app.evaluation.processor import new_state
from temposaga.app.facts.catalog import Catalog
from temposaga.app.operations.labels import check_tag
from temposaga.app.saga.contract import ExecutionResult, new_id
from temposaga.compat import control_digest
from temposaga.tooling import startup_lint

if TYPE_CHECKING:
    from temposaga.app.saga.contract import Effect

LOG = logging.getLogger(__name__)
# the log of a running call travels with its heartbeats: send it soon, for it is what a timeout leaves behind
HEARTBEAT_EVERY = timedelta(seconds=1)
LATE = ".late"  # suffix of the session that holds events whose own session is gone
NEWS = ("completed", "partial", "no_effect", "refused")  # answers that may contradict how a session ended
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
    """The worker of the sessions queue, which first makes sure sessions can be labelled.

    It runs and stops the workers of the other queues, and the one of the control queue, with it.
    """

    search_client: Client | None = None
    others: tuple[Worker, ...] = ()

    async def run(self) -> None:
        """Serve until shut down."""
        await self._ensure()
        serving = [super().run(), *(other.run() for other in self.others)]
        await asyncio.gather(*serving)

    async def shutdown(self) -> None:
        """Stop both workers."""
        stopping = [super().shutdown(), *(other.shutdown() for other in self.others)]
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
    config: TempoConfig,
    *,
    queues: Iterable[str] | None = None,
    search_attributes: bool = True,
    versioned: bool = True,
) -> Worker:
    """Build the workers of one process: by default for every queue the catalog and `config` use.

    `queues` limits the activities this process runs, by queue name without the prefix, to give workloads
    their own nodes: `queues=[MEM_BOUND]`. Every worker also takes the workflow tasks of the sessions and
    serves the control queue.

    Workers are versioned: they take the build of `manifest.json` as their Temporal Build ID and sessions stay
    pinned to it; the control worker has a Build ID of its own and its workflow moves to the current one. Both
    deployments, `config.app` and `<app>-control`, need a current version before they get any work.

    A versioned worker of the rules queue first checks that rules, catalog and connectors can run together,
    which needs the `opa` binary, and raises `RuntimeError` when they cannot.

    `versioned=False` works only where the `STAGE` environment variable starts with sbx, dev or tst.
    `search_attributes=False` is for test servers without search; give the same to `Sessions`.
    """
    if queues is None:
        queues = (GENERAL, config.rules_task_queue, *activities.queues())
    served = sorted({check_queue(name) for name in queues})
    if not served:
        msg = "a worker needs at least one queue"
        raise ValueError(msg)
    sessions, controls = _versions(activities, config.app) if versioned else _unversioned()
    if versioned and config.rules_task_queue in served:
        _check_rules(activities)
    activities.stops = Stops(client, config.sessions_queue)
    activities.config = config
    serve(config)
    everything = [activities.rules_eval, activities.record_data, *activities.handlers()]
    processes = getattr(activities.processor.engine, "processes", None)
    shared: dict[str, Any] = {
        "deployment_config": sessions,
        "default_heartbeat_throttle_interval": HEARTBEAT_EVERY,
        "max_heartbeat_throttle_interval": HEARTBEAT_EVERY,
        "graceful_shutdown_timeout": timedelta(seconds=config.shutdown_grace),
    }

    def serving(name: str) -> dict[str, Any]:
        options: dict[str, Any] = {**shared, "task_queue": config.task_queue(name), "activities": everything}
        options["max_concurrent_activities"] = config.concurrency(name, processes)
        if limit := config.queue(name).max_per_second:
            options["max_task_queue_activities_per_second"] = limit
        return options

    general: dict[str, Any] = {**shared, "task_queue": config.sessions_queue}
    if GENERAL in served:
        general = serving(GENERAL)
    built = SessionWorker(client, workflows=[SessionWorkflow], **general)
    control = ControlActivities(client)
    built.others = (
        *(Worker(client, **serving(name)) for name in served if name != GENERAL),
        Worker(
            client,
            task_queue=config.control_queue,
            workflows=[ControlWorkflow],
            activities=[control.list_sessions, control.signal_sessions],
            deployment_config=controls,
        ),
    )
    built.search_client = client if search_attributes else None
    return built


def telemetry(url: str, **options: Any) -> Runtime:
    """A Temporal runtime that pushes the SDK's metrics to an OpenTelemetry collector.

    Connect workers with `Client.connect(..., runtime=telemetry("http://collector:4317"))`. Activity
    metrics carry `activity_type`, which names task type and operation. For OTLP over HTTP give the full
    URL and `http=True`. `options` are those of `temporalio.runtime.OpenTelemetryConfig`.

    The metrics of the engine get buckets that fit them, and every metric the resource attribute `instance`. The
    collector has to make it a label, or the counters of two worker processes cannot be told apart.
    """
    return metrics_runtime(url, **options)


def _versions(activities: Activities, deployment: str) -> tuple[WorkerDeploymentConfig, WorkerDeploymentConfig]:
    """Versioning of the session worker and of the control worker."""
    if "." in deployment:
        msg = f"a deployment name cannot contain a dot: {deployment}"
        raise ValueError(msg)
    build = getattr(activities.processor.engine, "build", None)
    if not build:
        msg = "a versioned worker needs a built application: run `temposaga build`"
        raise RuntimeError(msg)
    LOG.info("deployment %s runs build %s, control build %s", deployment, build, control_digest())

    def config(name: str, build_id: str, behavior: VersioningBehavior) -> WorkerDeploymentConfig:
        version = WorkerDeploymentVersion(name, build_id)
        return WorkerDeploymentConfig(version=version, use_worker_versioning=True, default_versioning_behavior=behavior)

    return (
        config(deployment, build, VersioningBehavior.PINNED),
        config(f"{deployment}-control", control_digest(), VersioningBehavior.AUTO_UPGRADE),
    )


def _check_rules(activities: Activities) -> None:
    """Refuse to take work with rules that lint finds unsafe, even when the manifest says they were built."""
    processor = activities.processor
    rules_dir = getattr(processor.engine, "rules_dir", None)
    if rules_dir is None:
        return  # an engine that is not built from files has nothing to read
    if errors := startup_lint(
        rules_dir, processor.catalog, activities.connectors, getattr(processor.engine, "engine_name", DEFAULT_ENGINE)
    ):
        msg = "the rules cannot run:\n" + "\n".join(errors[:20])
        raise RuntimeError(msg)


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
        return {**event, "output": None, "unreadable": f"reply larger than {BATCH_BYTES} bytes"}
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
    kind = f"undo_{event['status']}" if key.endswith(".undo") else event["status"]
    return any(
        entry["kind"] == kind and entry.get("external_id") == event.get("external_id") for entry in instance["evidence"]
    )


def _check(session_id: str) -> None:
    check_item_id(session_id.removesuffix(LATE))


class Sessions:
    """Sends events to sessions and reads their state."""

    def __init__(
        self,
        client: Client,
        config: TempoConfig,
        *,
        search_attributes: bool = True,
    ) -> None:
        """`config` is the one of the workers of the application."""
        self.client = client
        self.config = config
        self._large = asyncio.Lock()  # large events go one by one, or all would see the same room
        self.options = {"search_attributes": search_attributes}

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
        event_id = check_item_id(event_id or new_id())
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
            task_queue=self.config.sessions_queue,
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
        event = _sized({**event, "id": event.get("id") or new_id()})
        try:
            async with self._gate(event):
                event = await self._admit(session_id, event)
                await self.client.get_workflow_handle(session_id).signal("event", event)
        except RPCError as error:
            if error.status is not RPCStatusCode.NOT_FOUND:
                raise
            news = event.get("status") in NEWS or event.get("compared")
            if event.get("kind") != "outcome" or not news:
                raise SessionClosedError(session_id) from error
            await self._late(session_id, event)
        return event["id"]

    async def hold(self, task_type: str, message_id: str, result: ExecutionResult) -> str:
        """Keep a message of a party that belongs to no known request, until an operator resolves it.

        It goes to a session of its task type and day, `unmatched-<aggregate>-<task>-<yyyymmdd>`, as an
        `unknown_instance` issue. No rules run there. Returns the event id.
        """
        # aggregate and task name, cut so that the session id stays within its limit
        slug = task_type.removeprefix("task.").replace(".", "-")[:44]
        session_id = f"unmatched-{slug}-{time.strftime('%Y%m%d', time.gmtime())}"
        event_id = hashlib.sha256(f"{task_type}|{message_id}".encode()).hexdigest()[:32]
        event = _sized(
            {
                "id": event_id,
                "kind": "outcome",
                "op": "reply",
                "instance": f"unmatched.{event_id}",
                "status": str(result.status),
                "external_id": result.external_id,
                "detail": result.detail or f"message {message_id} of the party"[:200],
            }
        )
        state = {**new_state(session_id), "sealed": True}
        await self._start(session_id, event, {"state": state}, WorkflowIDReusePolicy.ALLOW_DUPLICATE)
        return event_id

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
            return {**event, "output": None, "unreadable": "session busy: reply data not stored"}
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
            told = [{k: event[k] for k in ("instance", "status", "external_id", "detail")} for event in events]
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
