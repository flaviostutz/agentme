"""One step of a ladder through a Temporal test server: one dimension of a small application at a given size.

usage: python ladder_sessions.py <events|sessions|data|input|reply> <size>
Prints one JSON object: the seconds from the first input until everything was processed.
"""

import asyncio
import json
import os
import sys
import tempfile
import time
from pathlib import Path

from pydantic import BaseModel
from temporalio.testing import WorkflowEnvironment

from support import CONFIG
from temposaga.adapters.connectors.rules import RegoEngine
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.history import data_used
from temposaga.adapters.temporal.runtime import SessionNotFoundError, Sessions, worker
from temposaga.app.evaluation.processor import Processor
from temposaga.app.facts.catalog import Catalog, FactType, Goal, TaskType, attribute
from temposaga.app.saga.contract import ExecutionResult, Status

RULES = """package rules.app

import rego.v1

task contains {"name": "task.app.work", "item": order.id, "params": {"id": order.id}, "rule": "work"} if {
	order := input.app.order
	order.work
}

emit contains {"name": "goal.app.done", "rule": "done"} if {
	input.reply.app.work[_]
}
"""
TABLE_RULE = """
emit contains {"name": "derived.app.size", "rule": "size", "value": count(data.app.table.text)} if {
	input.app.order
}
"""


class Order(BaseModel):
    id: str = attribute("Reference of the order the customer quotes about it.")
    amount: int = attribute("Amount of the order, which the business collects from the customer.")
    work: bool = attribute("Whether the order needs the external work the customer waits for.")
    note: str = attribute("Free text of the customer, carried along with the order.")


class Params(BaseModel):
    id: str = attribute("Reference of the order the work is done for, known to the customer.")


class Reply(BaseModel):
    note: str = attribute("Answer of the party, which the business keeps as its proof of the work.")


class Table(BaseModel):
    text: str = attribute("Values the rules are configured with, which the business maintains.")


class AppData(BaseModel):
    table: Table = attribute("Table the rules are configured with by the business.")


class Party:
    """Does the work at once, and answers with a note of the given size."""

    def __init__(self, reply_bytes: int) -> None:
        self.note = "r" * reply_bytes

    async def submit(self, ctx):
        return ExecutionResult(Status.COMPLETED, external_id=f"x-{ctx.session_id}", output={"note": self.note})


def application(folder: Path, data_bytes: int, reply_bytes: int) -> Activities:
    facts = [
        FactType("input.app.order", Order, description="The order of one customer."),
        FactType("derived.app.size", description="Length of the configured table."),
    ]
    work = TaskType(
        "task.app.work", description="External work of an order.", effect="read_only", mode="sync",
        params_model=Params, reply_model=Reply, max_reply_bytes=10_000_000,
    )  # fmt: skip
    goal = Goal("goal.app.done", description="The work of the order is done.")
    catalog = Catalog(facts, [work], [goal], {"app": AppData} if data_bytes else None)
    (folder / "app.rego").write_text(RULES + (TABLE_RULE if data_bytes else ""))
    loader = (lambda: ({"app": {"table": {"text": "x" * data_bytes}}}, 1)) if data_bytes else None
    engine = RegoEngine(folder, verify=False, timeout=60, max_mb=4000, engine=os.environ.get("ENGINE", "regorus"))
    return Activities(Processor(catalog, engine, data=loader), {work.name: Party(reply_bytes)}, "s" * 32)


def order(session: str, *, work: bool, amount: int = 1, note: int = 0) -> dict:
    return {"id": session, "amount": amount, "work": work, "note": "n" * note}


def problems(state: dict) -> str:
    """The issues a session shows, such as content it did not store."""
    return ", ".join(sorted({f"{name}:{kind}" for name, kinds in state["issues"].items() for kind in kinds}))


async def until(sessions: Sessions, session: str, reached) -> tuple[str, dict]:
    """Wait until the state is as wanted, or shows an issue and stays as it is; return the issue and the state."""
    seen, since = None, time.perf_counter()
    while True:
        await asyncio.sleep(0.1)
        try:
            state = await sessions.state(session)
        except SessionNotFoundError:  # no state before the first pass, which takes long at a large size
            continue
        if reached(state):
            return problems(state), state
        now = json.dumps(state, sort_keys=True)
        if now != seen:
            seen, since = now, time.perf_counter()
        elif problems(state) and time.perf_counter() - since > 5:
            return problems(state), state


async def step(ladder: str, size: int, env, sessions: Sessions) -> str:
    """Run one step; return what is worth noting about its outcome."""
    send = sessions.send_input
    if ladder == "events":  # corrections of one input of one session
        for number in range(1, size + 1):
            await send("s", "input.app.order", order("s", work=False, amount=number))
        note, _ = await until(sessions, "s", lambda s: s["facts"].get("input.app.order", {}).get("version") == size)
        described = await env.client.get_workflow_handle("s").describe()
        return note or f"{described.history_length} history events in the last run"
    if ladder == "sessions":  # sessions at the same time on one worker
        names = [f"s{n}" for n in range(size)]
        await asyncio.gather(*(send(n, "input.app.order", order(n, work=True)) for n in names))
        await asyncio.gather(*(env.client.get_workflow_handle(n).result() for n in names))
        return ""
    await send("s", "input.app.order", order("s", work=True, note=size if ladder == "input" else 0))
    note, state = await until(sessions, "s", lambda s: s["completed"])
    if ladder == "data":
        began = time.perf_counter()
        used = await data_used(env.client, "s")
        whole = bool(used) and len(used[0].get("value", {}).get("text", "")) == size
        read = f"history read back in {time.perf_counter() - began:.2f} s" if whole else "**value not in history**"
        return note or read
    return note or ("" if state["completed"] else "not completed")


async def main(ladder: str, size: int) -> None:
    os.environ.setdefault("STAGE", "dev")  # a local server with no releases: run unversioned
    with tempfile.TemporaryDirectory() as folder:
        activities = application(Path(folder), size if ladder == "data" else 0, size if ladder == "reply" else 0)
        async with await WorkflowEnvironment.start_local(dev_server_log_level="never") as env:
            async with worker(env.client, activities, CONFIG, search_attributes=False, versioned=False):
                sessions = Sessions(env.client, CONFIG, search_attributes=False)
                began = time.perf_counter()
                try:
                    note = await step(ladder, size, env, sessions)
                except Exception as error:  # noqa: BLE001 - a size the runtime refuses is the finding
                    note = f"refused: {type(error).__name__}: {error}"[:150]
                figures = {"ladder": ladder, "size": size, "seconds": round(time.perf_counter() - began, 2)}
                print(json.dumps({**figures, "note": note}), flush=True)
    os._exit(0)  # a pass that was given up may still be evaluating in a thread


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1], int(sys.argv[2])))
