"""Everything an operations tool needs: find sessions, read them, act on them and control a crisis.

No authentication here: the application that mounts it decides who may do what and names the actor.
"""

import asyncio
import base64
import time
import uuid
from collections.abc import Callable, Mapping, Sequence
from datetime import timedelta
from typing import TYPE_CHECKING, Any, cast

from temporalio.api.enums.v1 import TaskQueueType
from temporalio.api.taskqueue.v1 import TaskQueue
from temporalio.api.workflowservice.v1 import DescribeTaskQueueRequest
from temporalio.client import Client, WorkflowExecution, WorkflowExecutionStatus
from temporalio.common import QueryRejectCondition
from temporalio.exceptions import WorkflowAlreadyStartedError
from temporalio.service import RPCError, RPCStatusCode

from regosaga import INGEST_ISSUES, EvaluationError, InvalidFactError, check_item_id
from temposaga.adapters.temporal.activities import queues_of
from temposaga.adapters.temporal.config import GENERAL, TempoConfig
from temposaga.adapters.temporal.control import (
    CONTROL_WORKFLOW,
    QUERY_SECONDS,
    Stops,
    control_id,
)
from temposaga.adapters.temporal.history import data_used, read_history
from temposaga.adapters.temporal.runtime import (
    SessionClosedError,
    SessionNotFoundError,
    Sessions,
)
from temposaga.adapters.temporal.search import GOAL_ATTRIBUTE, LABELS_ATTRIBUTE
from temposaga.app.evaluation import monitor
from temposaga.app.evaluation.bounds import MAX_ACTOR, check_text
from temposaga.app.evaluation.control import undo_problem
from temposaga.app.evaluation.processor import Processor
from temposaga.app.facts.catalog import Catalog
from temposaga.app.operations import views
from temposaga.app.operations.history import ACTIONS
from temposaga.app.operations.labels import check_label, check_tag, tags_of

if TYPE_CHECKING:
    from regosaga import RulesEngine

OPS = ("submit", "cancel", "compensate", "poll")
BULK_ACTIONS = ("retry", "pause", "resume", "claim", "tag", "note")
MAX_MATCHED = 10_000  # sessions of one bulk action
MAX_SCANNED = 20_000  # sessions of a report over labels
MAX_READ = 1_000  # sessions whose state a report reads
GROWTH_ALLOWED = 1.1
_PARALLEL = 20


class ActorRequiredError(ValueError):
    """Every change needs to say who asked for it."""


class RefusedError(Exception):
    """The action makes no sense now."""


class GrewError(RefusedError):
    """Many more sessions match than were confirmed."""

    def __init__(self, count: int, confirmed: int) -> None:
        super().__init__(f"{count} sessions match, {confirmed} were confirmed: preview again")
        self.count = count


def _actor(actor: str) -> str:
    if not actor or not actor.strip():
        msg = "every action needs an actor"
        raise ActorRequiredError(msg)
    check_text(actor, "actor")
    return actor.strip()[:MAX_ACTOR]


def _query(labels: Sequence[str], goal: str | None, *, running: bool) -> str:
    parts = ["WorkflowType='StatefulSession'"]
    parts += ["ExecutionStatus='Running'"] if running else []
    parts += [f'SrLabels = "{check_label(label)}"' for label in labels]
    parts += [f'SrGoal = "{check_label(goal)}"'] if goal else []
    return " AND ".join(parts)


def _listed(item: WorkflowExecution) -> dict[str, Any]:
    return {
        "session_id": item.id,
        "goal": item.typed_search_attributes.get(GOAL_ATTRIBUTE),
        "labels": list(item.typed_search_attributes.get(LABELS_ATTRIBUTE) or []),
        "status": item.status.name.lower() if item.status else "",
        "started_at": int(item.start_time.timestamp()),
    }


class Operations:
    """The operations API of one application."""

    def __init__(  # noqa: PLR0913 - keyword arguments of the public API
        self,
        client: Client,
        catalog: Catalog,
        config: TempoConfig,
        *,
        inputs: Sequence[str],
        build: str | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        """`inputs` are the input facts that rules read, to tell which ones a session still misses.

        `build` is the build the catalog belongs to (`RegoEngine.build`): data of a session pinned to
        another one is not checked against this catalog, its own workers do that.
        """
        self.client = client
        self.catalog = catalog
        self.config = config
        self.inputs = tuple(inputs)
        self.build = build
        self.clock = clock
        self.sessions = Sessions(client, config)
        self._processor = Processor(catalog, cast("RulesEngine", None))  # never evaluates rules here
        self._stops = Stops(client, config.sessions_queue, ttl=0)

    def _now(self) -> int:
        return int(self.clock())

    async def _of_another_build(self, session_id: str) -> bool:
        """Tell whether a session is pinned to a build that this catalog may not describe."""
        try:
            found = await self.sessions.build_id_of(session_id)
        except SessionNotFoundError:
            return False
        return found is not None and found != self.build

    # see

    async def search(
        self,
        labels: Sequence[str] = (),
        goal: str | None = None,
        *,
        running: bool = True,
        limit: int = 50,
        cursor: str | None = None,
    ) -> dict[str, Any]:
        """Sessions that have all the labels, one page at a time."""
        token = base64.urlsafe_b64decode(cursor) if cursor else None
        pages = self.client.list_workflows(
            _query(labels, goal, running=running), page_size=max(1, min(limit, 1000)), next_page_token=token
        )
        await pages.fetch_next_page()
        following = pages.next_page_token
        return {
            "items": [_listed(item) for item in pages.current_page or []],
            "next": base64.urlsafe_b64encode(following).decode() if following else None,
        }

    async def count(self, labels: Sequence[str] = (), goal: str | None = None, *, running: bool = True) -> int:
        """How many sessions have all the labels."""
        return (await self.client.count_workflows(_query(labels, goal, running=running))).count

    async def _matching(self, labels: Sequence[str], goal: str | None, limit: int) -> list[dict[str, Any]]:
        found = []
        async for item in self.client.list_workflows(_query(labels, goal, running=True), page_size=1000):
            found.append(_listed(item))
            if len(found) >= limit:
                break
        return found

    async def state(self, session_id: str) -> dict[str, Any]:
        """The latest state: facts, why it waits, what may be done and what Temporal is running."""
        state = await self.sessions.state(session_id)
        described = await self.client.get_workflow_handle(session_id).describe()
        pending = [
            {"activity": a.activity_type.name, "attempt": a.attempt, "state": a.state}
            for a in described.raw_description.pending_activities
        ]
        missing: dict[str, str] = {}

        def shown(name: str, view: Callable[[], Any]) -> Any:
            return views.readable(missing, name, view)

        actions = shown("actions", lambda: views.actions(state, self.catalog))
        if actions is not None and described.status != WorkflowExecutionStatus.RUNNING:
            closed = {"allowed": False, "why": "the session is closed"}
            actions = [{**a, **closed} for a in actions]
        now = self._now()
        return {
            "session_id": session_id,
            "build": await self.sessions.build_id_of(session_id),
            "summary": shown("summary", lambda: monitor.summary(state, self.catalog, now)),
            "facts": shown("facts", lambda: monitor.facts_of(state, self.catalog)),
            "sources": shown("sources", lambda: monitor.sources_of(state)),
            "waiting": shown("waiting", lambda: views.waiting(state, self.catalog, self.inputs)),
            "actions": actions,
            "tags": shown("tags", lambda: tags_of(state, self.catalog)),
            "paused": state.get("paused"),
            "held": list(state.get("blocked", {}).values()),
            "claim": state.get("claim"),
            "notes": state.get("notes", []),
            "missing": missing,
            "temporal": {
                "status": described.status.name.lower() if described.status else "",
                "run_id": described.run_id,
                "history_length": described.history_length,
                "pending_activities": pending,
            },
        }

    async def data_used(self, session_id: str) -> list[dict[str, Any]]:
        """The data the session was evaluated with, each value from the time it changed; see `history.data_used`."""
        return await data_used(self.client, session_id)

    async def explain(self, session_id: str, instance_id: str) -> dict[str, Any]:
        """Why one task exists and what happened to it; empty when unknown."""
        state = await self.sessions.state(session_id)
        missing: dict[str, str] = {}
        found = views.readable(missing, "task", lambda: monitor.explain(state, self.catalog, instance_id))
        return {"id": instance_id, "missing": missing} if missing else found

    async def history(self, session_id: str, *, limit: int = 200, cursor: int = 0) -> dict[str, Any]:
        """Events, fact changes, calls and operator actions, oldest first, as far as Temporal keeps them."""
        check_item_id(session_id)
        try:
            entries, truncated = await read_history(self.client, session_id)
        except RPCError as error:
            if error.status is RPCStatusCode.NOT_FOUND:
                raise SessionNotFoundError(session_id) from error
            raise
        end = max(0, cursor) + max(1, limit)
        start = entries[0]["at"] if entries else None
        return {
            "entries": entries[max(0, cursor) : end],
            "next": end if end < len(entries) else None,
            "truncated": truncated,
            "from": start,
        }

    async def export(self, session_id: str) -> dict[str, Any]:
        """The state and the whole history, for an audit or a ticket."""
        history = await self.history(session_id, limit=10**9)
        return {"state": await self.state(session_id), "history": history, "exported_at": self._now()}

    # act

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
        """Record an input fact, checked against the catalog when the session is of its build."""
        try:
            self.catalog.validate_input(name, value)
        except InvalidFactError:
            if not await self._of_another_build(session_id):
                raise
        return await self.sessions.send_input(session_id, name, value, event_id=event_id, sequence=sequence, tags=tags)

    def _event(self, kind: str, actor: str, **given: Any) -> dict[str, Any]:
        if kind not in ACTIONS:
            msg = f"unknown action {kind!r}"
            raise RefusedError(msg)
        if kind == "tag":
            for key, value in (given.get("tags") or {}).items():
                check_tag(key, value)
                if key in self.catalog.tags:
                    msg = f"tag {key} is read from facts and cannot be given"
                    raise RefusedError(msg)
        event = {"kind": kind, "actor": _actor(actor), "id": uuid.uuid4().hex}
        return event | {k: v for k, v in given.items() if v}

    async def act(  # noqa: PLR0913 - keyword arguments of the public API
        self,
        session_id: str,
        kind: str,
        *,
        actor: str,
        instance: str = "",
        evidence: str = "",
        text: str = "",
        tags: Mapping[str, str] | Sequence[str] | None = None,
    ) -> str:
        """Do one operator action; returns the event id."""
        event = self._event(kind, actor, instance=instance, evidence=evidence, text=text, tags=tags)
        # what another build allows is for its own workers to judge
        checked = kind in ("undo", "retry") and not await self._of_another_build(session_id)
        if checked and kind == "undo":
            # checked here too, to tell why at once
            state = await self.sessions.state(session_id)
            found = state["instances"].get(instance)
            problem = undo_problem(state, found, self.catalog) if found else "unknown task"
            if problem:
                raise RefusedError(problem)
        if checked and kind == "retry":
            state = await self.sessions.state(session_id)
            retry = next(a for a in views.actions(state, self.catalog) if a["action"] == "retry")
            if not retry["allowed"]:
                raise RefusedError(retry["why"])
        return await self.sessions.send(session_id, event)

    async def preview(self, session_id: str, kind: str, *, instance: str = "") -> dict[str, Any]:
        """The calls an action would cause right away. Nothing is sent or changed."""
        state = await self.sessions.state(session_id)
        event = self._event(kind, "preview", instance=instance)
        stops = await self._stops.read()
        try:
            commands = self._processor.upcoming(state, self._now(), events=[event], stops=stops)
        except (KeyError, EvaluationError) as error:
            msg = f"the calls of this session cannot be told with this catalog: {error}"
            raise RefusedError(msg) from error
        return {
            "calls": [
                {"op": c["op"], "task": c["type"], "instance": c["instance"], "params": c.get("params")}
                for c in commands
            ]
        }

    async def bulk_preview(self, labels: Sequence[str] = (), goal: str | None = None) -> dict[str, Any]:
        """How many sessions a bulk action would reach, and a sample of them."""
        sample = await self.search(labels, goal, limit=10)
        return {"count": await self.count(labels, goal), "sample": sample["items"]}

    async def bulk(  # noqa: PLR0913 - keyword arguments of the public API
        self,
        kind: str,
        *,
        actor: str,
        confirm_count: int,
        labels: Sequence[str] = (),
        goal: str | None = None,
        text: str = "",
        tags: Mapping[str, str] | None = None,
    ) -> dict[str, Any]:
        """Do one action on every matching session. `confirm_count` is the number the preview showed."""
        _actor(actor)
        if kind not in BULK_ACTIONS:
            msg = f"{kind} cannot be done in bulk, only {', '.join(BULK_ACTIONS)}"
            raise RefusedError(msg)
        found = await self._matching(labels, goal, MAX_MATCHED + 1)
        if len(found) > MAX_MATCHED:
            msg = f"more than {MAX_MATCHED} sessions match: narrow the filter"
            raise RefusedError(msg)
        if len(found) > confirm_count * GROWTH_ALLOWED:
            raise GrewError(len(found), confirm_count)
        slots = asyncio.Semaphore(_PARALLEL)

        async def one(session_id: str) -> tuple[str, str]:
            async with slots:
                try:
                    await self.act(session_id, kind, actor=actor, text=text, tags=tags)
                except (RefusedError, SessionClosedError, SessionNotFoundError) as error:
                    return session_id, str(error) if isinstance(error, RefusedError) else type(error).__name__
                return session_id, ""

        results = await asyncio.gather(*(one(item["session_id"]) for item in found))
        return {
            "done": [session_id for session_id, problem in results if not problem],
            "refused": [{"session_id": s, "why": problem} for s, problem in results if problem],
        }

    # crisis

    async def _command(self, command: dict[str, Any]) -> None:
        """Deliver to the control workflow, creating it when there is none."""
        try:
            await self.client.start_workflow(
                CONTROL_WORKFLOW,
                {},
                id=control_id(self.config.sessions_queue),
                task_queue=self.config.control_queue,
                start_signal="command",
                start_signal_args=[command],
                rpc_timeout=timedelta(seconds=10),
            )
        except WorkflowAlreadyStartedError:
            await self.client.get_workflow_handle(control_id(self.config.sessions_queue)).signal("command", command)

    async def _control(self, query: str) -> Any:
        """Ask the control workflow; None when there is none."""
        handle = self.client.get_workflow_handle(control_id(self.config.sessions_queue))
        try:
            return await handle.query(
                query, reject_condition=QueryRejectCondition.NOT_OPEN, rpc_timeout=timedelta(seconds=QUERY_SECONDS * 5)
            )
        except RPCError as error:
            if error.status is RPCStatusCode.NOT_FOUND:
                return None
            raise

    async def stops(self) -> dict[str, Any]:
        """Stops in force. `readable` is false when they cannot be read, and then none is applied."""
        try:
            found = await self._control("stops")
            reindexing = await self._control("reindexing")
        except Exception as error:  # noqa: BLE001 - report it instead of hiding that stops may not apply
            return {"readable": False, "problem": type(error).__name__, "stops": {}, "reindexing": None}
        return {"readable": True, "stops": found or {}, "reindexing": reindexing}

    def _stop_keys(self, task: str, ops: Sequence[str]) -> list[str]:
        if task not in self.catalog.tasks:
            msg = f"unknown task type {task}"
            raise RefusedError(msg)
        if unknown := sorted(set(ops) - set(OPS)):
            msg = f"unknown operation {unknown}; use {', '.join(OPS)}"
            raise RefusedError(msg)
        return [f"{task}:{op}" for op in ops]

    async def stop(self, task: str, *, actor: str, ops: Sequence[str] = OPS, reason: str = "") -> dict[str, Any]:
        """Hold the calls of one task type; stop all its operations to stop a provider."""
        check_text(reason, "reason")
        command = {"kind": "stop", "stops": self._stop_keys(task, ops), "by": _actor(actor), "reason": reason[:300]}
        await self._command(command)
        return await self.stops()

    async def lift(self, task: str, *, actor: str, rate: int, ops: Sequence[str] = OPS) -> dict[str, Any]:
        """Let held sessions go on, `rate` of them a minute."""
        if rate < 1:
            msg = "the rate is at least 1 session a minute"
            raise RefusedError(msg)
        keys = self._stop_keys(task, ops)
        current = await self.stops()
        if current["readable"] and not set(keys) & current["stops"].keys():
            msg = f"no stop of {task} is in force"
            raise RefusedError(msg)
        await self._command({"kind": "lift", "stops": keys, "rate": rate, "by": _actor(actor)})
        return await self.stops()

    async def reindex_preview(self) -> dict[str, Any]:
        """Running sessions that a reindex would wake."""
        return {"sessions": await self.count()}

    async def reindex(self, *, actor: str, rate: int) -> dict[str, Any]:
        """Wake every running session at `rate` a minute, so idle ones get labels. Current rules apply."""
        if rate < 1:
            msg = "the rate is at least 1 session a minute"
            raise RefusedError(msg)
        await self._command({"kind": "reindex", "rate": rate, "by": _actor(actor)})
        return await self.stops()

    # reports

    async def providers(self) -> dict[str, Any]:
        """Per task type: sessions that wait, fail and are held, and since when the oldest one runs."""
        found = await self._matching((), None, MAX_SCANNED)
        report: dict[str, dict[str, Any]] = {
            name: {"waiting": 0, "failing": 0, "held": 0, "oldest": None} for name in self.catalog.tasks
        }
        for item in found:
            labels = item["labels"]
            for name, entry in report.items():
                waits = f"waiting:{name}" in labels
                entry["waiting"] += waits
                entry["failing"] += f"failing:{name}" in labels
                entry["held"] += any(label.startswith(f"held:{name}:") for label in labels)
                if waits:
                    entry["oldest"] = min(filter(None, (entry["oldest"], item["started_at"])))
        return {"tasks": report, "sessions": len(found), "truncated": len(found) >= MAX_SCANNED}

    async def _states(self, ids: Sequence[str]) -> list[tuple[str, dict[str, Any]]]:
        slots = asyncio.Semaphore(_PARALLEL)

        async def one(session_id: str) -> tuple[str, dict[str, Any]] | None:
            async with slots:
                try:
                    return session_id, await self.sessions.state(session_id)
                except SessionNotFoundError:
                    return None

        return [item for item in await asyncio.gather(*(one(i) for i in ids)) if item]

    async def impact(self, labels: Sequence[str] = (), goal: str | None = None) -> dict[str, Any]:
        """What the matching sessions asked of each task, with whole number parameters summed."""
        found = await self._matching(labels, goal, MAX_READ + 1)
        states = await self._states([item["session_id"] for item in found[:MAX_READ]])
        return {
            "sessions": len(states),
            "truncated": len(found) > MAX_READ,
            "tasks": views.sum_params([state for _, state in states]),
        }

    async def rejected(self, *, limit: int = 100) -> list[dict[str, Any]]:
        """Messages that sessions could not take. Dismiss one with `resolve` and its `key`."""
        found = await self.search(("issue:ingest",), limit=limit)
        states = await self._states([item["session_id"] for item in found["items"]])
        return [
            {"session_id": session_id, "key": key, "events": events}
            for session_id, state in states
            for key, events in state["issues"].get(INGEST_ISSUES, {}).items()
        ]

    async def system(self) -> dict[str, Any]:
        """Workers, backlog and stops, by queue: every queue that sessions of this catalog use."""
        used = {GENERAL, self.config.rules_task_queue, *queues_of(self.catalog)}
        queues: dict[str, dict[str, Any]] = {}
        wanted = [(GENERAL, "workflow", TaskQueueType.TASK_QUEUE_TYPE_WORKFLOW)]
        wanted += [(name, "activity", TaskQueueType.TASK_QUEUE_TYPE_ACTIVITY) for name in sorted(used)]
        for name, kind, asked in wanted:
            answer = await self.client.workflow_service.describe_task_queue(
                DescribeTaskQueueRequest(
                    namespace=self.client.namespace,
                    task_queue=TaskQueue(name=self.config.task_queue(name)),
                    task_queue_type=asked,
                    report_pollers=True,
                    report_stats=True,
                )
            )
            queues.setdefault(name, {})[kind] = {
                "workers": sorted({p.identity for p in answer.pollers}),
                "backlog": answer.stats.approximate_backlog_count,
                "backlog_seconds": answer.stats.approximate_backlog_age.seconds,
            }
        return {"queues": queues, **await self.stops()}

    async def stuck(self) -> list[dict[str, Any]]:
        """Running sessions that need a person."""
        return [s for s in await self.sessions.summaries(self.catalog, self._now()) if s["stuck"]]

    async def metrics(self) -> str:
        """Prometheus figures of the running sessions."""
        return monitor.metrics(await self.sessions.summaries(self.catalog, self._now()))


__all__ = [
    "BULK_ACTIONS",
    "OPS",
    "ActorRequiredError",
    "GrewError",
    "Operations",
    "RefusedError",
    "SessionClosedError",
    "SessionNotFoundError",
]
