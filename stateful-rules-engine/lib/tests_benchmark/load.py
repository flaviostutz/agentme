"""Local load figures: evaluation cost by ruleset and session size, and sessions on a development server.

Run with `make benchmark`, or this file with `evaluation` or `server` for one half. The figures compare
versions and find limits of the engine; they say nothing about a production Temporal cluster.
"""

import asyncio
import json
import os
import statistics
import sys
import tempfile
import time
from pathlib import Path

sys.path[:0] = [
    str(Path(__file__).resolve().parents[1] / "tests"),
    str(Path(__file__).resolve().parents[2] / "examples/order-payment"),
]

from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from temporalio.testing import WorkflowEnvironment

from stateful_rules.adapters.connectors.rego.engine import RegoEngine, write_manifest
from stateful_rules.adapters.temporal.activities import Activities
from stateful_rules.adapters.temporal.runtime import Sessions, worker
from stateful_rules.app.evaluation.processor import Processor, new_state
from stateful_rules.app.facts.catalog import Catalog, FactType, Goal, TaskType
from stateful_rules.app.saga.contract import Outcome, Result
from support import CATALOG, ENGINE, order

os.environ["STAGE"] = "tst"  # the workers here run unversioned

SESSIONS = 300
OPEN = 1000
# rules, rules per package, items; the second line shows why lint limits the package size
CASES = (
    (10, 10, 10),
    (100, 100, 10),
    (100, 10, 10),
    (300, 10, 10),
    (300, 25, 10),
    (10, 10, 300),
    (10, 10, 1000),
    (100, 10, 300),
)


def ruleset(folder: Path, count: int, per_package: int) -> RegoEngine:
    """`count` rules that each read the items and conclude something, plus one task per item."""
    rules = [
        f'emit contains {{"name": "derived.app.d{n}", "rule": "d{n}", "value": total}} if {{\n'
        f"\ttotal := sum([row.qty | row := input.facts.input.app.rows.value.items[_]; row.qty > {n % 10}])\n}}\n"
        for n in range(count - 1)
    ]
    rules.append(
        'task contains {"name": "task.app.work", "item": id, "params": {"qty": row.qty}, "rule": "work"} if {\n'
        "\trow := input.facts.input.app.rows.value.items[id]\n}\n"
    )
    for start in range(0, count, per_package):
        head = f"package rules.load{start}\n\nimport rego.v1\n"
        (folder / f"load{start}.rego").write_text("\n".join([head, *rules[start : start + per_package]]))
    write_manifest(folder)
    return RegoEngine(folder, verify=False)  # measured without a build


def evaluation() -> None:
    """Time of one pass that creates all tasks and of one later pass, by rules and items."""
    print("| Rules | Per package | Items | First pass ms | Later pass ms | State KB |\n|---|---|---|---|---|---|")
    for rules, per, items in CASES:
        facts = [FactType("input.app.rows"), *(FactType(f"derived.app.d{n}") for n in range(rules))]
        catalog = Catalog(facts, [TaskType("task.app.work", mode="async")], [Goal("goal.app.none")])
        with tempfile.TemporaryDirectory() as folder:
            processor = Processor(catalog, ruleset(Path(folder), rules, per))
        value = {"items": {f"i{n}": {"qty": n % 10} for n in range(items)}}
        event = {"id": "e", "kind": "input", "name": "input.app.rows", "value": value}
        start = time.perf_counter()
        state = processor.process(new_state("s"), [event], 0)["state"]
        first = time.perf_counter() - start
        times = []
        for _ in range(3):
            start = time.perf_counter()
            processor.process(state, [], 1)
            times.append(time.perf_counter() - start)
        size = len(json.dumps(state)) / 1000
        print(
            f"| {rules} | {per} | {items} | {first * 1000:.0f} | {statistics.median(times) * 1000:.0f} | {size:.0f} |"
        )


class Instant(ApprovalDesk):
    """Pays at once and notes when."""

    def __init__(self) -> None:
        super().__init__()
        self.paid: dict[str, float] = {}

    async def invoke(self, ctx):
        self.paid[ctx.session_id] = time.perf_counter()
        return Outcome(Result.APPLIED, ref="p", data={"payment_id": "p"})


async def server() -> None:
    """Short sessions from first event to payment, then the cost of reading many open ones."""
    desk = Instant()
    activities = Activities(Processor(CATALOG, ENGINE), dict.fromkeys(CATALOG.tasks, desk), "s" * 32)
    local = WorkflowEnvironment.start_local(dev_server_log_level="never")
    async with await local as env, worker(env.client, activities, search_attributes=False, versioned=False):
        sessions = Sessions(env.client, search_attributes=False)
        start = time.perf_counter()
        await asyncio.gather(*(sessions.send_input(f"s{n}", "input.order.details", order()) for n in range(SESSIONS)))
        while len(desk.paid) < SESSIONS:
            await asyncio.sleep(0.05)
        times = sorted(paid - start for paid in desk.paid.values())
        print(f"\n{SESSIONS} sessions at once, one worker: {SESSIONS / times[-1]:.0f} payments requested per second,")
        print(f"median {statistics.median(times):.1f} s, slowest {times[-1]:.1f} s")

        slots = asyncio.Semaphore(100)

        async def start_one(number: int) -> None:
            async with slots:
                await sessions.send_input(f"o{number}", "input.order.details", order())

        await asyncio.gather(*(start_one(n) for n in range(OPEN - SESSIONS)))
        while len(await sessions.running()) < OPEN:
            await asyncio.sleep(0.5)
        await asyncio.sleep(5)
        start = time.perf_counter()
        found = await sessions.summaries(CATALOG, 0)
        print(f"reading {len(found)} open sessions (stuck, metrics, preview): {time.perf_counter() - start:.1f} s")


if __name__ == "__main__":
    parts = sys.argv[1:] or ["evaluation", "server"]
    if "evaluation" in parts:
        evaluation()
    if "server" in parts:
        asyncio.run(server())
