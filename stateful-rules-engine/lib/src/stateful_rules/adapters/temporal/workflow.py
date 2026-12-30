"""The session workflow: owns the state and runs one pass at a time.

It only moves data. Facts, rules and saga logic live in the `process` activity, connector
calls in the `execute` activity, so this code rarely needs a Temporal version change.
"""

import asyncio
from datetime import timedelta
from typing import Any

from temporalio import workflow
from temporalio.common import RetryPolicy
from temporalio.exceptions import ActivityError

from stateful_rules.adapters.temporal.search import GOAL_ATTRIBUTE, LABELS_ATTRIBUTE
from stateful_rules.app.evaluation.loop import SessionLoop
from stateful_rules.app.evaluation.processor import new_state

WORKFLOW_NAME = "StatefulSession"
PASS_ATTEMPTS = 5
MAX_CALLS = 20  # calls one session runs at the same time


@workflow.defn(name=WORKFLOW_NAME)
class SessionWorkflow:
    """One workflow per session, with the session id as workflow id."""

    @workflow.init
    def __init__(self, start: dict[str, Any]) -> None:
        self._start = start
        self._loop = SessionLoop(start, self._now())
        self._slots = asyncio.Semaphore(MAX_CALLS)
        self._tasks: set[asyncio.Task[None]] = set()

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
            elif loop.finished(self._now()):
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
        try:
            result = await workflow.execute_activity(
                "process",
                args=[session_id, loop.state, events, self._now(), sorted(loop.running)],
                start_to_close_timeout=timedelta(seconds=self._start.get("pass_timeout", 60)),
                retry_policy=RetryPolicy(maximum_attempts=PASS_ATTEMPTS),
            )
        except ActivityError as error:
            kind = getattr(error.cause, "type", None) or type(error.cause).__name__
            # only our own messages are safe to keep: others may quote fact values
            detail = f"{kind}: {error.cause}" if kind == "EvaluationError" else kind
            loop.failed(events, new_state(session_id), detail, self._now())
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
            try:
                outcome = await workflow.execute_activity(
                    "execute",
                    call,
                    start_to_close_timeout=timedelta(seconds=self._start.get("call_timeout", 120)),
                    retry_policy=RetryPolicy(maximum_attempts=1),
                )
            except ActivityError:
                # the call may have happened: ask for its status later
                detail = "no answer in time, or the worker stopped"
                outcome = {"outcome": "unknown", "detail": detail, "raised": True}
        self._loop.finish(call, outcome, self._now())
