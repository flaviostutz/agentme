"""Worker and client helpers."""

import asyncio
import json
import logging
import time
import uuid
from collections.abc import Callable, Iterable, Mapping
from contextlib import AbstractAsyncContextManager, nullcontext
from datetime import timedelta
from typing import TYPE_CHECKING, Any, TypeVar

from temporalio.client import Client, WorkflowExecutionStatus, WorkflowFailureError
from temporalio.common import WorkflowIDReusePolicy
from temporalio.exceptions import WorkflowAlreadyStartedError
from temporalio.service import RPCError, RPCStatusCode
from temporalio.worker import Worker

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

if TYPE_CHECKING:
    from stateful_rules.app.saga.contract import Effect

LOG = logging.getLogger(__name__)
TASK_QUEUE = "stateful-rules"
LATE = ".late"  # suffix of the session that holds events whose own session is gone
LINGER_SECONDS = 60
NEWS = ("applied", "not_applied", "refused")  # answers that may contradict how a session ended
PARALLEL_READS = 20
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


def worker(
    client: Client, activities: Activities, *, task_queue: str = TASK_QUEUE, search_attributes: bool = True
) -> Worker:
    """Build a worker that serves sessions and the control workflow.

    `search_attributes=False` is for test servers without search; give the same to `Sessions`.
    """
    activities.stops = Stops(client, task_queue)
    control = ControlActivities(client)
    built = SessionWorker(
        client, task_queue=task_queue, workflows=[SessionWorkflow], activities=[activities.process, activities.execute]
    )
    built.control = Worker(
        client,
        task_queue=control_queue(task_queue),
        workflows=[ControlWorkflow],
        activities=[control.list_sessions, control.signal_sessions],
    )
    built.search_client = client if search_attributes else None
    return built


def _sized(event: dict[str, Any]) -> dict[str, Any]:
    """An event that a session can take. An effect is never refused because its reply is too large."""
    event = bounded(event)
    if len(json.dumps(event)) <= BATCH_BYTES:
        return event
    if event.get("kind") == "outcome":
        return {**event, "data": None, "unreadable": f"reply larger than {BATCH_BYTES} bytes"}
    msg = f"event larger than {BATCH_BYTES} bytes: store the body elsewhere and send a reference"
    raise InvalidFactError(msg)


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
        call_timeout: int = 120,
        pass_timeout: int = 60,
    ) -> None:
        """`call_timeout` limits one connector call and `pass_timeout` one evaluation, in seconds."""
        self.client = client
        self.task_queue = task_queue
        self._large = asyncio.Lock()  # large events go one by one, or all would see the same room
        self.options = {
            "search_attributes": search_attributes,
            "call_timeout": call_timeout,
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

        An effect or a failure (such as a bounced payment) reported after the session completed
        opens it again, so it is handled like any other, and so does an operator's `undo`.
        Everything else is rejected.
        """
        _check(session_id)
        event = _sized({**event, "id": event.get("id") or uuid.uuid4().hex})
        handle = self.client.get_workflow_handle(session_id)
        for _ in range(3):
            try:
                async with self._gate(event):
                    event = await self._admit(session_id, event)
                    await handle.signal("event", event)
            except RPCError as error:
                if error.status is not RPCStatusCode.NOT_FOUND:
                    raise
                news = event.get("outcome") in NEWS or event.get("compared")
                if event.get("kind") != "undo" and (event.get("kind") != "outcome" or not news):
                    raise SessionClosedError(session_id) from error
            else:
                return event["id"]
            if await self._reopen(session_id, event):
                return event["id"]
        msg = "the session keeps closing and opening"
        raise TimeoutError(msg)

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

    async def _reopen(self, session_id: str, event: dict[str, Any]) -> bool:
        """Start a completed session again; False when it already runs."""
        started = time.monotonic()
        try:
            found = await self.client.get_workflow_handle(session_id).describe()
            if found.status is WorkflowExecutionStatus.RUNNING:
                return False
            closed = self.client.get_workflow_handle(session_id, run_id=found.run_id)
            carried = {**(await closed.result(follow_runs=False))["carried"], "linger": LINGER_SECONDS}
            LOG.warning("%s opens a completed session: %s", event.get("kind"), session_id)
        except (RPCError, WorkflowFailureError) as error:
            if isinstance(error, RPCError) and error.status is not RPCStatusCode.NOT_FOUND:
                raise
            if event.get("kind") == "undo":  # without the state there is nothing to compensate from
                raise SessionClosedError(session_id) from error
            # after retention, or terminated by hand: keep the event where stuck detection finds it.
            # Sealed: it only holds the issue and completes when an operator resolves it.
            LOG.error("late answer for a session whose state is gone: %s", session_id)  # noqa: TRY400
            carried = {"state": {**new_state(session_id.removesuffix(LATE)), "sealed": True}}
            session_id = session_id.removesuffix(LATE) + LATE
        # A run opened by another late event stays open longer than reading and starting takes here,
        # so an older state can never replace a newer one: the event is signalled to that run instead.
        if time.monotonic() - started > LINGER_SECONDS / 2:
            msg = "reading the completed session took too long"
            raise TimeoutError(msg)
        try:
            await self._start(session_id, event, carried, WorkflowIDReusePolicy.ALLOW_DUPLICATE)
        except WorkflowAlreadyStartedError:
            return False  # another late event was faster
        return True

    async def state(self, session_id: str) -> dict[str, Any]:
        """State of a running or retained session."""
        state = await self._query(session_id)
        if state is None:
            raise SessionNotFoundError(session_id)
        return state

    async def _query(self, session_id: str) -> dict[str, Any] | None:
        """State of a session; None before its first pass."""
        _check(session_id)
        try:
            return await self.client.get_workflow_handle(session_id).query("state")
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
