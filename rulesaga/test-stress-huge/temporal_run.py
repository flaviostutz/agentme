"""One generated system on a real Temporal test server, through the real worker and workflow.

usage: python temporal_run.py <app folder> [seconds]
"""

import asyncio
import importlib
import json
import os
import sys
import time
from pathlib import Path

from temporalio.testing import WorkflowEnvironment

from rulesaga.adapters.connectors.rego import engine as rego
from rulesaga.adapters.temporal.activities import Activities
from rulesaga.adapters.temporal.runtime import Sessions, worker
from rulesaga.app.evaluation.processor import Processor
from rulesaga.app.saga.contract import ExecutionResult, Status


def out(**figures) -> None:
    print(json.dumps(figures), flush=True)


class Desk:
    """Approves at once."""

    def __init__(self) -> None:
        self.requests = 0

    async def submit(self, ctx):
        self.requests += 1
        return ExecutionResult(Status.COMPLETED, external_id=f"r{self.requests}", output={"decision": "approved"})

    async def poll(self, ctx):
        return ExecutionResult(Status.COMPLETED, external_id="r", output={"decision": "approved"})

    async def cancel(self, ctx):
        return ExecutionResult(Status.COMPLETED)

    async def compensate(self, ctx):
        return ExecutionResult(Status.COMPLETED)


async def main(app: Path, limit: float) -> None:
    os.environ.setdefault("STAGE", "dev")  # a local server with no releases: run unversioned
    sys.path.insert(0, str(app))
    info = json.loads((app / "info.json").read_text())
    package = info["package"]
    catalog = importlib.import_module(f"{package}.models").MODELS
    events = json.loads((app / "events.json").read_text())
    desk = Desk()
    # manifest.json was written by run.py static
    activities = Activities(
        Processor(catalog, rego.RegoEngine(app / package, **({"timeout": 900, "max_mb": 7000} if "--relaxed" in sys.argv else {}))), dict.fromkeys(catalog.tasks, desk), "s" * 32
    )
    async with await WorkflowEnvironment.start_local(dev_server_log_level="never") as env:
        async with worker(env.client, activities, search_attributes=False, versioned=False):
            sessions = Sessions(env.client, search_attributes=False)
            start = time.perf_counter()
            for event in events:
                await sessions.send_input("case-1", event["name"], event["value"])
            out(inputs_sent=len(events), send_s=round(time.perf_counter() - start, 1))
            closed, state, last = False, None, ""
            while time.perf_counter() - start < limit:
                await asyncio.sleep(5)
                try:
                    state = await asyncio.wait_for(sessions.state("case-1"), 30)
                except Exception as error:  # noqa: BLE001
                    out(at_s=round(time.perf_counter() - start), query_error=f"{type(error).__name__}: {error}"[:200])
                    continue
                if not state:
                    out(at_s=round(time.perf_counter() - start), state="none yet")
                    continue
                handle = env.client.get_workflow_handle("case-1")
                described = await handle.describe()
                figures = {
                    "state_kb": len(json.dumps(state)) // 1024,
                    "instances": len(state["instances"]),
                    "requests": desk.requests,
                    "goal": state["goal"],
                    "completed": state["completed"],
                    "engine_issues": {k: str(v)[:150] for k, v in state["issues"].get("issue.engine.rules", {}).items()},
                    "history_events": described.history_length,
                    "history_mb": round(described.raw_info.history_size_bytes / 2**20, 1),
                    "status": str(described.status.name if described.status else None),
                }
                out(at_s=round(time.perf_counter() - start), **figures)
                if state["completed"]:
                    break
                now = json.dumps([figures["instances"], figures["requests"], figures["state_kb"]])
                if now == last and not closed and not state["sealed"] and desk.requests:
                    closed = True
                    await sessions.send_input("case-1", "input.case.closure", {"reason": "done"})
                last = now
            out(total_s=round(time.perf_counter() - start), requests=desk.requests, goal=state and state["goal"])
            if not (state and state["completed"]):
                await env.client.get_workflow_handle("case-1").terminate()


if __name__ == "__main__":
    asyncio.run(main(Path(sys.argv[1]).resolve(), float(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2][0].isdigit() else 600))
