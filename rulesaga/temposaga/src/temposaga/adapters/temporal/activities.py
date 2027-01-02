"""Activities: rule processing and connector calls."""

import asyncio
import json
import logging
import os
import socket
import time
from collections.abc import Callable, Mapping
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from temporalio import activity

from regosaga import DEADLINE
from temposaga.adapters.temporal.metrics import emit
from temposaga.adapters.temporal.workflow import activity_of
from temposaga.app.evaluation.bounds import MAX_FULL_REF, clean
from temposaga.app.evaluation.processor import Processor, new_state
from temposaga.app.facts.catalog import Catalog, TaskType
from temposaga.app.operations.labels import labels
from temposaga.app.saga.contract import Connector, Context, ExecutionResult, Status, make_reference

if TYPE_CHECKING:
    from temposaga.adapters.temporal.config import TempoConfig
    from temposaga.adapters.temporal.control import Stops

# of the time a pass may take; the rest is for recording events and labels
EVALUATION_SHARE = 0.8
LOG = logging.getLogger(__name__)
CALLS = logging.getLogger("rulesaga.calls")  # one line for every attempt to call a connector


def _plain(answer: ExecutionResult, max_bytes: int) -> dict[str, Any]:
    """The answer in a form that can be stored, whatever a connector took over from its party.

    An effect must not get lost because its reply cannot be stored: it is reported as unreadable.
    """
    data, unreadable = answer.output, None
    try:
        text = json.dumps(data, allow_nan=False)
        data = json.loads(text)
        if len(text) > max_bytes:
            unreadable = f"reply larger than {max_bytes} bytes"
        elif data is not None and not isinstance(data, dict):
            unreadable = "reply is not an object"
    except (TypeError, ValueError, RecursionError) as error:
        unreadable = f"reply is not JSON: {type(error).__name__}"
    plain = {
        "status": str(Status(answer.status)),
        "external_id": None if answer.external_id is None else str(answer.external_id)[:MAX_FULL_REF],
        "output": None if unreadable else data,
        "final": bool(answer.final),
    }
    if answer.detail:
        plain["detail"] = str(answer.detail)[:300]
    return clean({**plain, "unreadable": unreadable} if unreadable else plain)


async def _keep_alive(beat: Callable[[], None], seconds: float) -> None:
    """Report that a call is still running, for a connector that waits without saying anything."""
    while True:
        await asyncio.sleep(seconds)
        beat()


def _methods(task: TaskType) -> list[str]:
    """Connector methods the task type says it has."""
    optional = {
        "poll": task.supports_poll,
        "cancel": task.supports_cancel,
        "compensate": task.supports_compensate and task.effect == "mutating",
    }
    return ["submit", *(name for name, wanted in optional.items() if wanted)]


def _operations(task: TaskType) -> list[str]:
    """Operations of a task, each with an activity type of its own."""
    undo = ["poll_undo"] if task.supports_poll and task.effect == "mutating" else []
    return [*_methods(task), *undo]


def queues_of(catalog: Catalog) -> list[str]:
    """The queues that calls of a catalog are scheduled on, without the application prefix."""
    return sorted({task.queue_of(op) for task in catalog.tasks.values() for op in _operations(task)})


class Activities:
    """Activities bound to one catalog, ruleset and set of connectors.

    Start workers with `frozen=True` after restoring Temporal from a backup: parties are asked
    about every task, and nothing is sent until workers start without it.
    """

    def __init__(
        self, processor: Processor, connectors: Mapping[str, Connector], secret: str, *, frozen: bool = False
    ) -> None:
        missing = sorted(set(processor.catalog.tasks) - set(connectors))
        if missing:
            msg = f"no connector for task types {missing}"
            raise ValueError(msg)
        lacking = [
            f"{name}.{method}"
            for name, task in sorted(processor.catalog.tasks.items())
            for method in _methods(task)
            if not callable(getattr(connectors[name], method, None))
        ]
        if lacking:
            msg = f"connectors lack methods their task types declare: {', '.join(lacking)}"
            raise ValueError(msg)
        self.processor = processor
        self.connectors = connectors
        self.secret = secret
        self.frozen = frozen
        self.stops: Stops | None = None  # set by `worker`, which has the client
        self.config: TempoConfig | None = None  # set by `worker`

    def _run(  # noqa: PLR0913, PLR0917 - runs in a thread with the arguments of the activity
        self,
        session_id: str,
        state: dict[str, Any] | None,
        events: list[dict[str, Any]],
        now: int,
        busy: list[str],
        stops: dict[str, int],
    ) -> dict[str, Any]:
        result = self.processor.process(
            state or new_state(session_id), events, now, busy=busy, frozen=self.frozen, stops=stops
        )
        build = getattr(self.processor.engine, "build", None)
        result["metric_labels"] = {"build_id": build or "unversioned"}
        if self.config:
            result["metric_labels"]["app"] = self.config.app
        result["metrics"] += self._loads()
        try:
            inputs = getattr(self.processor.engine, "inputs", ())
            result["labels"] = labels(result["state"], self.processor.catalog, now, inputs=inputs, build=build)
        except Exception as error:  # noqa: BLE001 - searching must not stop the session
            LOG.warning("no labels for %s: %s", session_id, type(error).__name__)
            result["labels"] = ["status:labels_failed"]
        if self.config:
            result["calls_per_session"] = self.config.calls_per_session
        return result

    def _loads(self) -> list[list[Any]]:
        """How long loading rules and data took in this worker since the last pass that asked."""
        drain = getattr(self.processor.engine, "drain_loads", None)
        found = [("rules", ms) for ms in drain()] if drain else []
        found += [("data", ms) for ms in self.processor.data.drain_loads()]
        return [["ruleset_load_duration", ms, {"kind": kind}] for kind, ms in found]

    @activity.defn(name="rules:eval")
    async def rules_eval(
        self, session_id: str, state: dict[str, Any] | None, events: list[dict[str, Any]], now: int, busy: list[str]
    ) -> dict[str, Any]:
        """Run one processing pass."""
        if activity.in_activity() and (timeout := activity.info().start_to_close_timeout):
            # the thread cannot be cancelled: it must stop by itself, and say why, before Temporal gives up
            DEADLINE.set(time.monotonic() + timeout.total_seconds() * EVALUATION_SHARE)
        releases = {e["stop"]: e["epoch"] for e in events if isinstance(e, dict) and e.get("kind") == "release_stop"}
        stops = await self.stops.read(releases) if self.stops else {}
        # in a thread: a long evaluation must not delay connector calls into a timeout
        return await asyncio.to_thread(self._run, session_id, state, events, now, busy, stops)

    @activity.defn(name="rules:record_data")
    async def record_data(self, name: str, digest: str, piece: int, version: int) -> dict[str, Any]:
        """One piece of a data fact that a session was evaluated with: the result keeps it in its history."""
        found = await asyncio.to_thread(self.processor.data.piece, name, digest, piece)
        return {**found, "name": name, "version": version}

    def handlers(self) -> list[Callable[..., Any]]:
        """One activity `task:<task type>:<operation>` for every operation of every task.

        Every worker has all of them: after a change of queues, a call that already waits still runs.
        """
        return [
            self._handler(activity_of(name, operation))
            for name, task in sorted(self.processor.catalog.tasks.items())
            for operation in _operations(task)
        ]

    def queues(self) -> list[str]:
        """The queues that calls of the catalog are scheduled on, without the application prefix."""
        return queues_of(self.processor.catalog)

    def _handler(self, name: str) -> Callable[..., Any]:
        async def call(command: dict[str, Any]) -> dict[str, Any]:
            return await self.execute(command)

        return activity.defn(name=name)(call)

    async def _stopped(self, command: dict[str, Any], operation: str) -> bool:
        if self.stops is None:
            return False
        stop = f"{command['type']}:{operation}"
        epoch = (await self.stops.read()).get(stop)
        return epoch is not None and command.get("released") != epoch

    async def _skipped(self, command: dict[str, Any], calls: int) -> dict[str, Any] | None:
        """The answer to give without calling the connector, if there is one."""
        operation = "poll" if command["op"] == "poll_undo" else command["op"]
        queried = self.processor.catalog.tasks[command["type"]].supports_poll
        if self.frozen and (operation == "cancel" or not queried):
            return {"status": str(Status.UNKNOWN)}
        if calls > command.get("settings", {}).get("attempts", 1):
            # pausing or resetting an activity in Temporal runs it again, past the limit of its task type
            return {"status": str(Status.UNKNOWN), "detail": "not called again: no attempt left"}
        asking = command["op"] in ("poll", "poll_undo")
        if not (asking or calls > 1) or not await self._stopped(command, operation):
            return None
        if asking:
            return {"status": "held"}
        return {"status": str(Status.UNKNOWN), "detail": "stopped by an operator while retrying"}

    def _reason(self, command: dict[str, Any], record: dict[str, Any]) -> str:
        """Why a call was answered without its provider."""
        if self.frozen:
            return "frozen"
        return "exhausted" if record["calls"] > command.get("settings", {}).get("attempts", 1) else "stopped"

    def _measure(self, command: dict[str, Any], info: "activity.Info | None", record: dict[str, Any]) -> None:
        """Metrics of one attempt to call a connector; without `info` nothing was called."""
        if info is None:
            return
        status = {"status": record["status"]}
        records = [["task_call_total", 1, status], ["task_call_duration", record["ms"], status]]
        if "error" in record:
            records.append(["task_call_error_total", 1, {"error": record["error"]}])
        if record["calls"] > 1:
            records.append(["task_call_retry_total", 1, {}])
        scheduled, started = info.current_attempt_scheduled_time, info.started_time
        if scheduled and started:
            records.append(["task_call_wait_duration", max(0, int((started - scheduled).total_seconds() * 1000)), {}])
        self._count(command, info, records)

    def _count(self, command: dict[str, Any], info: "activity.Info | None", records: list[list[Any]]) -> None:
        """Send call metrics with the labels of the call; outside an activity there is no meter."""
        if info is None:
            return
        app = self.config.app if self.config else "unknown"
        labels = {
            "app": app,
            "build_id": getattr(self.processor.engine, "build", None) or "unversioned",
            "task_type": command["type"],
            "op": command["op"],
            "queue": info.task_queue.removeprefix(f"{app}:"),
        }
        emit(activity.metric_meter, records, labels)

    async def execute(self, command: dict[str, Any]) -> dict[str, Any]:
        """Call the connector of one command and normalise the answer.

        The answer carries a `log` of the call. The same record is sent with heartbeats, so that a call that
        times out keeps what happened until then, and written to the `rulesaga.calls` logger. It holds
        no parameters and no reply.
        """
        info = activity.info() if activity.in_activity() else None
        attempt = info.attempt if info else 1
        # a reset puts the attempt back to 1: the record heartbeated by the previous run still counts its call
        previous = info.heartbeat_details[0] if info and info.heartbeat_details else {}
        record: dict[str, Any] = {
            "op": command["op"],
            "key": command["key"],
            "attempt": attempt,
            "calls": max(attempt, previous.get("calls", 0) + 1),
            "worker": f"{os.getpid()}@{socket.gethostname()}",
            "queue": info.task_queue if info else "",
            "started": datetime.now(UTC).isoformat(timespec="milliseconds"),
        }
        beat = (lambda: activity.heartbeat(record)) if info else None
        notes: list[str] = []
        record["notes"] = notes
        started = time.monotonic()
        called = False  # the provider was, or was about to be, reached

        def ended(outcome: str, error: str = "") -> dict[str, Any]:
            record.update(ms=int((time.monotonic() - started) * 1000), status=outcome)
            if error:
                record["error"] = error
            self._measure(command, info if called else None, record)
            CALLS.info("%s:%s %s", command["type"], command["op"], json.dumps(record))
            return record

        def answered(answer: dict[str, Any], error: str = "") -> dict[str, Any]:
            return {**answer, "log": ended(answer["status"], error)}

        if skipped := await self._skipped(command, record["calls"]):
            self._count(command, info, [["task_call_skipped_total", 1, {"reason": self._reason(command, record)}]])
            return answered(skipped)
        called = True
        connector = self.connectors[command["type"]]
        # after a restore, a call planned before the backup may have happened after it: only ask
        method = "poll" if self.frozen or command["op"] == "poll_undo" else command["op"]
        if beat:
            beat()
        ctx = Context(
            session_id=command["session_id"],
            instance_id=command["instance"],
            key=command["key"],
            params=command["params"],
            external_id=command["external_id"],
            reference=make_reference(self.secret, command["key"]),
            notes=notes,
            heartbeat=beat,
        )
        every = command.get("settings", {}).get("heartbeat")
        alive = asyncio.create_task(_keep_alive(beat, every / 3)) if beat and every else None
        try:
            answer = await getattr(connector, method)(ctx)
            return answered(_plain(answer, self.processor.catalog.tasks[command["type"]].max_reply_bytes))
        except asyncio.CancelledError:
            ended("cancelled")  # timed out, or the worker stops
            raise
        except Exception as error:
            kind = type(error).__name__
            LOG.warning("connector %s %s failed: %s", command["type"], method, kind)
            settings = command.get("settings", {})
            retried = info and record["calls"] < settings.get("attempts", 1)
            if retried and kind not in settings.get("non_retryable", ()):
                ended("retried", kind)
                raise  # Temporal tries again
            cause = f"{kind}: {error}"[:300]  # stored with the session and shown in the issue
            return answered(clean({"status": str(Status.UNKNOWN), "detail": cause, "raised": True}), kind)
        finally:
            if alive:
                alive.cancel()
