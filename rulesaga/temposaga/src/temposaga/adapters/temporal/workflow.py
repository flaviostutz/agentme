"""The session workflow: owns the state and runs one pass at a time.

It only moves data. Facts, rules and saga logic live in the `rules:eval` activity, connector
calls in one activity `task:<task type>:<operation>` each, so this code rarely needs a Temporal version change.
How a call is scheduled comes with its command, which `rules:eval` recorded in the history.
"""

import asyncio
from datetime import timedelta
from typing import Any

from temporalio import workflow
from temporalio.common import RetryPolicy
from temporalio.exceptions import ActivityError, ApplicationError, TimeoutType
from temporalio.exceptions import TimeoutError as ActivityTimeoutError

with workflow.unsafe.imports_passed_through():
    # not reloaded in the sandbox, so that workflows read the configuration of their worker. Queue names and
    # timeouts read from it may change under open sessions: replay compares only activity types and ids
    from temposaga.adapters.temporal import config as tempo

from regosaga import ENGINE_ISSUES
from temposaga.adapters.temporal.metrics import emit
from temposaga.adapters.temporal.search import GOAL_ATTRIBUTE, LABELS_ATTRIBUTE
from temposaga.app.evaluation.loop import SessionLoop
from temposaga.app.evaluation.processor import new_state
from temposaga.app.operations.labels import ANY_ISSUE

WORKFLOW_NAME = "StatefulSession"
RECORD_ATTEMPTS = 5
PASS_RETRY_INTERVAL = 60  # the longest wait between two tries of a pass


def activity_of(task_type: str, op: str) -> str:
    """Activity type of one operation of a task type."""
    return f"task:{task_type.removeprefix('task.')}:{op}"


def _seconds(settings: dict[str, Any], name: str) -> timedelta | None:
    return timedelta(seconds=settings[name]) if name in settings else None


def lost_outcome(error: ActivityError, settings: dict[str, Any]) -> dict[str, Any]:
    """What is known when an activity gave no answer."""
    cause = error.cause
    unclaimed = isinstance(cause, ActivityTimeoutError) and cause.type == TimeoutType.SCHEDULE_TO_START
    unserved = isinstance(cause, ApplicationError) and cause.type == "NotFoundError"
    # with retries an earlier attempt may have run
    if (unclaimed or unserved) and settings.get("attempts", 1) == 1:
        return {"status": "not_sent", "detail": "no worker took the call"}
    # the call may have happened: find out later
    return {"status": "unknown", "detail": "no answer in time, or the worker stopped", "raised": True}


def pass_failure(error: ActivityError, seconds: int, window: int) -> str:
    """Why a pass failed, in words that may be kept: other messages may quote fact values."""
    cause = error.cause
    if isinstance(cause, ActivityTimeoutError) and cause.type == TimeoutType.SCHEDULE_TO_START:
        return f"timeout: no rules worker took the pass within {window} seconds"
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
        self._active = 0  # calls with an activity that has not ended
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
                if "started_at" in (loop.state or {}):
                    self._emit([["workflow_completed_total", 1, {}]])
                return {"session_id": start["session_id"], "goal": goal, "carried": loop.carried()}
            else:
                await self._wait()

    def _now(self) -> int:
        return int(workflow.now().timestamp())

    def _config(self) -> tempo.TempoConfig:
        return tempo.serving(workflow.info().task_queue)

    def _rules_queue(self) -> str:
        config = self._config()
        return config.task_queue(config.rules_task_queue)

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
        seconds, window = self._config().pass_timeout, self._config().pass_retry
        try:
            result = await workflow.execute_activity(
                "rules:eval",
                args=[session_id, loop.state, events, self._now(), sorted(loop.running)],
                task_queue=self._rules_queue(),
                start_to_close_timeout=timedelta(seconds=seconds),
                schedule_to_close_timeout=timedelta(seconds=window),
                # a second shorter, so that a pass nobody took says so and not only that time ran out
                schedule_to_start_timeout=timedelta(seconds=max(1, window - 1)),
                retry_policy=RetryPolicy(maximum_interval=timedelta(seconds=PASS_RETRY_INTERVAL)),
            )
        except ActivityError as error:
            known = ((loop.state or {}).get("issues") or {}).get(ENGINE_ISSUES, {})
            if "rule_activity_failed" not in known:  # not seen by the pass that succeeds, which drops it
                self._emit([["issue_raised_total", 1, {"kind": "rule_activity_failed"}]])
            loop.failed(events, new_state(session_id), pass_failure(error, seconds, window), self._now())
            self._label_failure()
            return
        loop.metric_labels = result.get("metric_labels", loop.metric_labels)
        self._emit(result.get("metrics", []))
        # the state is saved in the history before any of its commands runs
        self._spawn(loop.absorb(result, self._now()))
        await self._record_data(result.get("record", []))
        if self._start.get("search_attributes"):
            goal = GOAL_ATTRIBUTE.value_set(result["state"]["goal"] or "none")
            workflow.upsert_search_attributes([goal, LABELS_ATTRIBUTE.value_set(result["labels"])])

    async def _record_data(self, changed: list[dict[str, Any]]) -> None:
        """Keep the data the rules just used in the history, one piece in each activity result."""
        for fact in changed:
            for piece in range(fact["pieces"]):
                try:
                    await workflow.execute_activity(
                        "rules:record_data",
                        args=[fact["name"], fact["digest"], piece, fact["version"]],
                        task_queue=self._rules_queue(),
                        start_to_close_timeout=timedelta(seconds=60),
                        retry_policy=RetryPolicy(maximum_attempts=RECORD_ATTEMPTS),
                        summary=fact["name"],
                    )
                except ActivityError:
                    self._loop.unrecorded(fact["name"])
                    break

    def _emit(self, records: list[Any]) -> None:
        """Record metrics; the meter of the workflow records nothing while replaying."""
        labels = self._loop.metric_labels or {"app": self._config().app, "build_id": "unversioned"}
        emit(workflow.metric_meter, records, labels)

    def _label_failure(self) -> None:
        """A failed pass returns no labels: keep the old ones and add why it failed."""
        if self._start.get("search_attributes"):
            old = list(workflow.info().typed_search_attributes.get(LABELS_ATTRIBUTE) or [])
            failed = [ANY_ISSUE, "issue:rule_activity_failed"]
            if added := [label for label in failed if label not in old]:
                workflow.upsert_search_attributes([LABELS_ATTRIBUTE.value_set([*added, *old][:20])])

    def _spawn(self, calls: list[dict[str, Any]]) -> None:
        for call in calls:
            task = asyncio.create_task(self._call(call))
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)

    def _take_slot(self) -> bool:
        """Count one more running call, if the limit of the last pass allows it."""
        if self._active >= self._loop.calls_limit:
            return False
        self._active += 1
        return True

    async def _call(self, call: dict[str, Any]) -> None:
        # taken inside the condition: all waiting conditions are checked before any of their tasks goes on
        if not self._take_slot():
            await workflow.wait_condition(self._take_slot)
        try:
            await self._execute(call)
        finally:
            self._active -= 1

    async def _execute(self, call: dict[str, Any]) -> None:
        self._calls += 1
        settings, config = call["settings"], self._config()
        queue = settings["queue"]
        wait = settings.get("schedule_to_start") or config.queue(queue).schedule_to_start
        try:
            outcome = await workflow.execute_activity(
                activity_of(call["type"], call["op"]),
                call,
                task_queue=config.task_queue(queue),
                start_to_close_timeout=_seconds(settings, "start_to_close"),
                schedule_to_close_timeout=_seconds(settings, "schedule_to_close"),
                schedule_to_start_timeout=None if wait is None else timedelta(seconds=wait),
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
