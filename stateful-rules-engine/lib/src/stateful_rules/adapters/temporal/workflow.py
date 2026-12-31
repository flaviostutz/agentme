"""The session workflow: owns the state and runs one pass at a time.

It only moves data. Facts, rules and saga logic live in the `process` activity, connector
calls in one activity `<task type>:<operation>` each, so this code rarely needs a Temporal version change.
How a call is scheduled comes with its command, which `process` recorded in the history.
"""

import asyncio
from datetime import timedelta
from typing import Any

from temporalio import workflow
from temporalio.common import RetryPolicy
from temporalio.exceptions import ActivityError, ApplicationError, TimeoutType
from temporalio.exceptions import TimeoutError as ActivityTimeoutError

from stateful_rules.adapters.temporal.search import GOAL_ATTRIBUTE, LABELS_ATTRIBUTE
from stateful_rules.app.evaluation.loop import SessionLoop
from stateful_rules.app.evaluation.processor import new_state

WORKFLOW_NAME = "StatefulSession"
PASS_ATTEMPTS = 5
MAX_CALLS = 20  # calls one session runs at the same time


def _seconds(settings: dict[str, Any], name: str) -> timedelta | None:
    return timedelta(seconds=settings[name]) if name in settings else None


def lost_outcome(error: ActivityError, settings: dict[str, Any]) -> dict[str, Any]:
    """What is known when an activity gave no answer."""
    cause = error.cause
    unclaimed = isinstance(cause, ActivityTimeoutError) and cause.type == TimeoutType.SCHEDULE_TO_START
    unserved = isinstance(cause, ApplicationError) and cause.type == "NotFoundError"
    # with retries an earlier attempt may have run
    if (unclaimed or unserved) and settings.get("attempts", 1) == 1:
        return {"outcome": "not_sent", "detail": "no worker took the call"}
    # the call may have happened: find out later
    return {"outcome": "unknown", "detail": "no answer in time, or the worker stopped", "raised": True}


def pass_failure(error: ActivityError, seconds: int) -> str:
    """Why a pass failed, in words that may be kept: other messages may quote fact values."""
    cause = error.cause
    if isinstance(cause, ActivityTimeoutError):
        return f"timeout: the pass gave no result within {seconds} seconds"
    kind = getattr(cause, "type", None) or type(cause).__name__
    return f"{kind}: {cause}" if kind == "EvaluationError" else kind


@workflow.defn(name=WORKFLOW_NAME)
class SessionWorkflow:
    """One workflow per session, with the session id as workflow id."""

    @workflow.init
    def __init__(self, start: dict[str, Any]) -> None:
        self._start = start
        self._loop = SessionLoop(start)
        self._slots = asyncio.Semaphore(MAX_CALLS)
        self._tasks: set[asyncio.Task[None]] = set()
        self._calls = 0  # makes each activity id readable and unique

    @workflow.signal
    def event(self, event: dict[str, Any]) -> None:
        """Deliver an input, reply or operator event."""
        self._loop.receive(event)

    @workflow.query
    def state(self) -> dict[str, Any] | None:
        """Current state; `monitor` functions turn it into facts, explanations and stuck reasons."""
        return self._loop.state

    @workflow.run
    async def run(self, start: dict[str, Any]) -> dict[str, Any]:
        """Process events until the session completes."""
        loop = self._loop
        while True:
            # also reached after unchanged polls, which grow the history without a pass
            renew = workflow.info().is_continue_as_new_suggested()
            if renew and loop.may_renew():
                workflow.continue_as_new({**start, **loop.carried()})
            if renew and loop.running:
                # every pass adds the state to the history twice, and the server ends a session at 50 MB:
                # events wait until the running calls are answered
                await self._change()
                continue
            if not renew:
                self._spawn(loop.start_polls(self._now()))
            if loop.ready(self._now()):
                await self._pass()
            elif loop.finished():
                goal = (loop.state or {}).get("goal")
                return {"session_id": start["session_id"], "goal": goal, "carried": loop.carried()}
            else:
                await self._wait()

    def _now(self) -> int:
        return int(workflow.now().timestamp())

    async def _change(self) -> None:
        before = self._loop.changes
        await workflow.wait_condition(lambda: self._loop.changes != before)

    async def _wait(self) -> None:
        deadline, before = self._loop.deadline(), self._loop.changes
        timeout = None if deadline is None else timedelta(seconds=max(1, deadline - self._now()))
        try:
            await workflow.wait_condition(lambda: self._loop.changes != before, timeout=timeout)
        except TimeoutError:
            return

    async def _pass(self) -> None:
        loop, session_id = self._loop, self._start["session_id"]
        events = loop.take()
        seconds = self._start.get("pass_timeout", 60)
        try:
            result = await workflow.execute_activity(
                "process",
                args=[session_id, loop.state, events, self._now(), sorted(loop.running)],
                start_to_close_timeout=timedelta(seconds=seconds),
                retry_policy=RetryPolicy(maximum_attempts=PASS_ATTEMPTS),
            )
        except ActivityError as error:
            loop.failed(events, new_state(session_id), pass_failure(error, seconds), self._now())
            self._label_failure()
            return
        # the state is saved in the history before any of its commands runs
        self._spawn(loop.absorb(result, self._now()))
        if self._start.get("search_attributes"):
            goal = GOAL_ATTRIBUTE.value_set(result["state"]["goal"] or "none")
            workflow.upsert_search_attributes([goal, LABELS_ATTRIBUTE.value_set(result["labels"])])

    def _label_failure(self) -> None:
        """A failed pass returns no labels: keep the old ones and add why it failed."""
        if self._start.get("search_attributes"):
            old = list(workflow.info().typed_search_attributes.get(LABELS_ATTRIBUTE) or [])
            if "issue:pass_failed" not in old:
                workflow.upsert_search_attributes([LABELS_ATTRIBUTE.value_set(["issue:pass_failed", *old][:20])])

    def _spawn(self, calls: list[dict[str, Any]]) -> None:
        for call in calls:
            task = asyncio.create_task(self._call(call))
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)

    async def _call(self, call: dict[str, Any]) -> None:
        async with self._slots:
            self._calls += 1
            settings = call["settings"]
            try:
                outcome = await workflow.execute_activity(
                    f"{call['type']}:{call['op']}",
                    call,
                    task_queue=settings.get("queue"),
                    start_to_close_timeout=_seconds(settings, "start_to_close"),
                    schedule_to_close_timeout=_seconds(settings, "schedule_to_close"),
                    schedule_to_start_timeout=_seconds(settings, "schedule_to_start"),
                    heartbeat_timeout=_seconds(settings, "heartbeat"),
                    retry_policy=RetryPolicy(
                        maximum_attempts=settings["attempts"],
                        initial_interval=_seconds(settings, "initial_interval") or timedelta(seconds=1),
                        backoff_coefficient=settings.get("backoff", 2),
                        maximum_interval=_seconds(settings, "maximum_interval"),
                        non_retryable_error_types=settings.get("non_retryable"),
                    ),
                    activity_id=f"{call['instance']}:{call['op']}:{self._calls}",
                    summary=f"{call['type'].rsplit('.', 1)[-1]} {call['item']}",
                )
                outcome.pop("log", None)  # stays in the history; the session has no use for it
            except ActivityError as error:
                outcome = lost_outcome(error, settings)
        self._loop.finish(call, outcome, self._now())
