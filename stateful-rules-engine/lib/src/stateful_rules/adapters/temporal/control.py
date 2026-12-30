"""The control workflow: stops that hold calls back, their gradual release, and reindexing.

One per task queue, created by the first operation that needs it. Sessions never depend on it: when it
is missing, terminated, unreachable or slow, they run as if there were no stop.
"""

import asyncio
import logging
import time
from datetime import timedelta
from typing import Any

from temporalio import activity, workflow
from temporalio.client import Client
from temporalio.common import QueryRejectCondition, RetryPolicy

CONTROL_WORKFLOW = "StatefulControl"
SESSION_WORKFLOW = "StatefulSession"
TTL_SECONDS = 5  # a new stop is seen by every worker within this time
QUERY_SECONDS = 2
SETTLE_SECONDS = 10  # labels are searchable a moment after they are written
MAX_LISTED = 20_000
LOG = logging.getLogger(__name__)


def control_queue(task_queue: str) -> str:
    """Its own queue: behind a backlog of sessions a stop could not be read, and would not hold."""
    return f"{task_queue}-control"


def control_id(task_queue: str) -> str:
    """Workflow id of the control workflow."""
    return f"stateful-rules-control:{task_queue}"


class Stops:
    """The stops in force, as workers see them: cached, and empty whenever they cannot be read."""

    def __init__(self, client: Client, task_queue: str, ttl: float = TTL_SECONDS) -> None:
        self._client = client
        self._id = control_id(task_queue)
        self._ttl = ttl
        self._read_at: float | None = None
        self._found: dict[str, int] = {}
        self._lock = asyncio.Lock()

    async def read(self, at_least: dict[str, int] | None = None) -> dict[str, int]:
        """`<task type>:<op>` to the number of the stop. `at_least` names releases that must be known."""
        behind = any(self._found.get(stop, epoch) < epoch for stop, epoch in (at_least or {}).items())
        if not behind and self._fresh():
            return self._found
        # one reader asks; the others do not wait for it when they already know an answer
        if self._lock.locked() and self._read_at is not None and not behind and self._ttl:
            return self._found
        async with self._lock:
            if behind or not self._fresh():
                self._found = await self._query()
                self._read_at = time.monotonic()
            return self._found

    def _fresh(self) -> bool:
        return self._read_at is not None and time.monotonic() - self._read_at < self._ttl

    async def _query(self) -> dict[str, int]:
        handle = self._client.get_workflow_handle(self._id)
        try:
            stops = await handle.query(
                "stops",
                reject_condition=QueryRejectCondition.NOT_OPEN,
                rpc_timeout=timedelta(seconds=QUERY_SECONDS),
            )
        except Exception as error:  # noqa: BLE001 - control problems never block normal work
            LOG.debug("stops cannot be read: %s", type(error).__name__)
            return {}
        return {key: stop["epoch"] for key, stop in stops.items()}


class ControlActivities:
    """Activities of the control workflow. The worker gives them its client."""

    def __init__(self, client: Client) -> None:
        self.client = client

    @activity.defn(name="list_sessions")
    async def list_sessions(self, label: str) -> list[str]:
        """Ids of running sessions, all or those with a label."""
        query = f"WorkflowType='{SESSION_WORKFLOW}' AND ExecutionStatus='Running'"
        query += f' AND SrLabels = "{label}"' if label else ""
        found = []
        async for item in self.client.list_workflows(query, page_size=1000):
            found.append(item.id)
            if len(found) >= MAX_LISTED:
                break
        return found

    @activity.defn(name="signal_sessions")
    async def signal_sessions(self, ids: list[str], event: dict[str, Any], interval: float) -> None:
        """Send one event to each session, `interval` seconds apart. Safe to repeat."""
        done = activity.info().heartbeat_details
        for number in range(done[0] if done else 0, len(ids)):
            try:
                await self.client.get_workflow_handle(ids[number]).signal("event", event)
            except Exception as error:  # noqa: BLE001 - a closed session needs nothing
                LOG.info("session %s not signalled: %s", ids[number], type(error).__name__)
            activity.heartbeat(number + 1)
            await asyncio.sleep(interval)


@workflow.defn(name=CONTROL_WORKFLOW)
class ControlWorkflow:
    """Holds the stops and performs the rate-limited work."""

    @workflow.init
    def __init__(self, carried: dict[str, Any] | None = None) -> None:
        carried = carried or {}
        # `<task>:<op>` -> who, why, number, and while releasing the rate and the sessions already told
        self._stops: dict[str, dict[str, Any]] = carried.get("stops", {})
        self._reindex: dict[str, Any] | None = carried.get("reindex")
        self._changes = 0

    @workflow.signal
    def command(self, command: dict[str, Any]) -> None:
        """`stop`, `lift` or `reindex`."""
        kind = command.get("kind")
        now = int(workflow.now().timestamp() * 1000)
        for key in command.get("stops", []):
            if kind == "stop":
                # a new number, so that sessions released from an earlier stop are held again
                who = {"by": command.get("by", ""), "reason": command.get("reason", ""), "at": now // 1000}
                self._stops[key] = {**who, "epoch": now, "rate": None}
            elif kind == "lift" and key in self._stops:
                self._stops[key] |= {"rate": max(1, int(command.get("rate", 60))), "told": [], "queue": []}
        if kind == "reindex":
            self._reindex = {"rate": max(1, int(command.get("rate", 60))), "by": command.get("by", ""), "queue": None}
        self._changes += 1

    @workflow.query
    def stops(self) -> dict[str, Any]:
        """The stops in force."""
        return {key: {k: v for k, v in stop.items() if k not in ("told", "queue")} for key, stop in self._stops.items()}

    @workflow.query
    def reindexing(self) -> int | None:
        """Sessions still to be woken; None when no reindex runs."""
        if self._reindex is None:
            return None
        return len(self._reindex["queue"] or [])

    @workflow.run
    async def run(self, carried: dict[str, Any] | None = None) -> None:  # noqa: ARG002 - read by __init__
        """Work while there is something to release or reindex."""
        while True:
            if workflow.info().is_continue_as_new_suggested():
                workflow.continue_as_new({"stops": self._stops, "reindex": self._reindex})
            releasing = sorted(key for key, stop in self._stops.items() if stop["rate"])
            if not releasing and self._reindex is None:
                seen = self._changes
                await workflow.wait_condition(lambda seen=seen: self._changes != seen)
                continue
            for key in releasing:
                await self._release(key)
            if self._reindex is not None:
                await self._reindex_step()

    async def _list(self, label: str) -> list[str]:
        return await workflow.execute_activity(
            "list_sessions",
            label,
            start_to_close_timeout=timedelta(seconds=120),
            retry_policy=RetryPolicy(maximum_interval=timedelta(seconds=30)),
        )

    async def _signal(self, ids: list[str], event: dict[str, Any], rate: int) -> None:
        interval = 60 / rate
        await workflow.execute_activity(
            "signal_sessions",
            args=[ids, event, interval],
            start_to_close_timeout=timedelta(seconds=len(ids) * interval + 60),
            heartbeat_timeout=timedelta(seconds=interval + 30),
            retry_policy=RetryPolicy(maximum_interval=timedelta(seconds=30)),
        )

    async def _release(self, key: str) -> None:
        """Tell the next held sessions that they may pass; drop the stop once none is left."""
        stop = self._stops.get(key)
        if stop is None or not stop["rate"]:
            return
        epoch = stop["epoch"]
        if not stop["queue"]:
            told = set(stop["told"])
            stop["queue"] = [i for i in await self._list(f"held:{key}") if i not in told]
            if not stop["queue"]:
                await workflow.sleep(SETTLE_SECONDS)
                told = set(stop["told"])
                stop["queue"] = [i for i in await self._list(f"held:{key}") if i not in told]
        if self._stops.get(key) is not stop or stop["epoch"] != epoch or not stop["rate"]:
            return  # stopped again meanwhile
        if not stop["queue"]:
            del self._stops[key]
            return
        batch, stop["queue"] = stop["queue"][: min(50, stop["rate"])], stop["queue"][min(50, stop["rate"]) :]
        event = {"id": f"release:{key}:{epoch}", "kind": "release_stop", "stop": key, "epoch": epoch}
        await self._signal(batch, event, stop["rate"])
        stop["told"] += batch

    async def _reindex_step(self) -> None:
        job = self._reindex
        if job is None:
            return
        if job["queue"] is None:
            job["queue"] = await self._list("")
        batch, job["queue"] = job["queue"][: min(50, job["rate"])], job["queue"][min(50, job["rate"]) :]
        if batch:
            number = int(workflow.now().timestamp() * 1000)
            await self._signal(batch, {"id": f"reindex:{number}", "kind": "check"}, job["rate"])
        if not job["queue"] and self._reindex is job:
            self._reindex = None
