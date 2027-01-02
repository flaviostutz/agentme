"""One generated application as a session on a real Temporal test server, through the real worker and workflow.

usage: python temporal_run.py <app folder> [--limit seconds] [--items n] [--relaxed]

The application must be built (`run_sessions.py <app> static`). `--items` puts n items in every input fact,
`--relaxed` raises the limits of an evaluation and of a pass. Prints one JSON object per line as the session
goes, so a timeout still leaves figures, and a last one with `"final": true`.
"""

import argparse
import asyncio
import json
import os
import time
from collections import Counter
from pathlib import Path

from probe import LIMITS, events_of
from run import load, out, peak_mb
from temporalio.testing import WorkflowEnvironment

from support import CONFIG
from temposaga.adapters.connectors.rules import RegoEngine as SessionEngine
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.runtime import Sessions, worker
from temposaga.app.evaluation.processor import Processor
from temposaga.app.saga.contract import ExecutionResult, Status

SESSION = "case-1"
STUCK_AFTER = 90  # seconds with a failing engine and no progress, after which waiting tells nothing more


class Desk:
    """Approves at once, and counts what it was asked, to see that nothing is sent twice."""

    def __init__(self) -> None:
        self.asked: Counter = Counter()

    async def submit(self, ctx):
        self.asked[ctx.key] += 1
        return ExecutionResult(Status.COMPLETED, external_id=f"r-{ctx.key}"[:300], output={"decision": "approved"})

    async def poll(self, ctx):
        return ExecutionResult(Status.COMPLETED, external_id=f"r-{ctx.key}"[:300], output={"decision": "approved"})

    async def cancel(self, ctx):
        return ExecutionResult(Status.COMPLETED)

    async def compensate(self, ctx):
        return ExecutionResult(Status.COMPLETED)


def worker_mb() -> int:
    status = Path("/proc/self/status").read_text()
    return int(status.split("VmHWM:")[1].split()[0]) // 1024


def engine_issues(state: dict) -> dict[str, str]:
    """The issues of the engine itself, such as a failed evaluation, a failed pass or a full session."""
    return {
        kind: str(events[-1].get("detail", ""))[:200]
        for name, items in state["issues"].items()
        if name.startswith("issue.engine.")
        for kind, events in items.items()
        if events
    }


async def watch(env, sessions: Sessions, desk: Desk, limit: float, start: float) -> dict:
    """Follow the session until it completes, stops moving or runs out of time."""
    figures = {"completed": False, "goal": None, "max_state_kb": 0, "instances": 0, "max_history_events": 0,
               "max_history_mb": 0.0, "max_query_s": 0.0, "query_errors": 0, "engine_issues": {}}  # fmt: skip
    runs: set[str] = set()
    closed, last, moved = False, None, time.perf_counter()
    while time.perf_counter() - start < limit:
        await asyncio.sleep(2)
        described = await env.client.get_workflow_handle(SESSION).describe()
        runs.add(described.run_id)
        events, size = described.history_length, described.raw_info.history_size_bytes / 2**20
        figures["max_history_events"] = max(figures["max_history_events"], events)
        figures["max_history_mb"] = round(max(figures["max_history_mb"], size), 1)
        asked = time.perf_counter()
        try:
            state = await asyncio.wait_for(sessions.state(SESSION), 30)
        except Exception as error:  # noqa: BLE001 - a session that cannot be read is a finding
            figures["query_errors"] += 1
            out(at_s=round(asked - start), query_error=f"{type(error).__name__}: {error}"[:200], history_events=events)
            if time.perf_counter() - moved > max(STUCK_AFTER, limit / 3):
                break
            continue
        figures["max_query_s"] = round(max(figures["max_query_s"], time.perf_counter() - asked), 2)
        state_kb = len(json.dumps(state)) // 1024
        figures["max_state_kb"] = max(figures["max_state_kb"], state_kb)
        figures.update(instances=len(state["instances"]), goal=state["goal"], completed=state["completed"])
        figures["engine_issues"] |= engine_issues(state)
        now = (len(state["instances"]), len(desk.asked), state_kb, state["goal"])
        out(at_s=round(time.perf_counter() - start), instances=now[0], requests=now[1], state_kb=state_kb,
            history_events=events, engine_issues=sorted(engine_issues(state)))  # fmt: skip
        if state["completed"]:
            break
        if now != last:
            last, moved = now, time.perf_counter()
            continue
        if engine_issues(state) and time.perf_counter() - moved > STUCK_AFTER:
            break
        if not closed and not state["sealed"] and desk.asked:  # every desk answered: ask for the case to close
            closed = True
            await sessions.send_input(SESSION, "input.case.closure", {"reason": "done"})
    figures["runs"] = len(runs)  # more than one: the workflow continued as new
    return figures


async def main(app: Path, limit: float, items: int | None, relaxed: bool) -> None:
    os.environ.setdefault("STAGE", "dev")  # a local server with no releases: run unversioned
    info, root, catalog = load(app)
    events = events_of(app, items)
    desk = Desk()
    engine = SessionEngine(root, engine=os.environ.get("ENGINE", "regorus"), **(LIMITS if relaxed else {}))
    activities = Activities(Processor(catalog, engine), dict.fromkeys(catalog.tasks, desk), "s" * 32)
    async with await WorkflowEnvironment.start_local(dev_server_log_level="never") as env:
        async with worker(env.client, activities, CONFIG, search_attributes=False, versioned=False):
            sessions = Sessions(env.client, CONFIG, search_attributes=False, **({"pass_timeout": 1800} if relaxed else {}))
            start, refused = time.perf_counter(), ""
            for number, event in enumerate(events):
                try:
                    await sessions.send_input(SESSION, event["name"], event["value"])
                except Exception as error:  # noqa: BLE001 - a server or session that refuses input is a finding
                    refused = f"input {number}: {type(error).__name__}: {error}"[:200]
                    break
            send_s = round(time.perf_counter() - start, 1)
            out(inputs=len(events), send_s=send_s, refused=refused)
            figures = await watch(env, sessions, desk, limit, start)
            total_s = round(time.perf_counter() - start, 1)
            timeouts = 0
            try:
                history = await env.client.get_workflow_handle(SESSION).fetch_history()
                timeouts = sum(e.HasField("activity_task_timed_out_event_attributes") for e in history.events)
            except Exception as error:  # noqa: BLE001
                out(history_error=str(error)[:200])
            out(final=True, system=info["name"], items=items or info["items"], relaxed=relaxed, inputs=len(events),
                send_s=send_s, refused=refused, total_s=total_s, requests=len(desk.asked),
                repeated=sum(n > 1 for n in desk.asked.values()), activity_timeouts=timeouts,
                worker_mb=worker_mb(), engine_mb=peak_mb(engine), **figures)  # fmt: skip
            if not figures["completed"]:
                await env.client.get_workflow_handle(SESSION).terminate()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("app", type=Path)
    parser.add_argument("--limit", type=float, default=600)
    parser.add_argument("--items", type=int)
    parser.add_argument("--relaxed", action="store_true")
    args = parser.parse_args()
    asyncio.run(main(args.app.resolve(), args.limit, args.items, args.relaxed))
    os._exit(0)  # a pass that was given up may still be evaluating in a thread
