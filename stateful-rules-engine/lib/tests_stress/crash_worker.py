"""A worker that kills itself once, at a chosen point, next to a provider that is not idempotent."""

import asyncio
import dataclasses
import os
import signal
import sys
from pathlib import Path

from order_payment.models import MODELS as CATALOG
from temporalio.client import Client

from stateful_rules.adapters.connectors.rego.engine import RegoEngine
from stateful_rules.adapters.temporal.activities import Activities
from stateful_rules.adapters.temporal.runtime import worker
from stateful_rules.app.evaluation.processor import Processor
from stateful_rules.app.facts.catalog import OPERATIONS, Catalog, Operation
from stateful_rules.app.saga.contract import Outcome, Result
from support import RULES

QUICK = dict.fromkeys(OPERATIONS, Operation(start_to_close=3))
FAST = [
    dataclasses.replace(t, poll_every=1, visibility_delay=1, late_window=0, operations=QUICK)
    for t in CATALOG.tasks.values()
]


class Killer:
    """Dies with SIGKILL the first time the chosen point is reached."""

    def __init__(self, folder: Path, point: str) -> None:
        self.folder, self.point = folder, point

    def __call__(self, point: str) -> None:
        marker = self.folder / "killed"
        if point == self.point and not marker.exists():
            marker.touch()
            os.kill(os.getpid(), signal.SIGKILL)


class LedgerProvider:
    """Appends every effect to a file, also a repeated one."""

    def __init__(self, killer: Killer) -> None:
        self.kill, self.ledger = killer, killer.folder / "ledger"

    def _write(self, op: str) -> None:
        self.kill(f"{op}-before")
        with self.ledger.open("a") as file:
            file.write(f"{op}\n")
        self.kill(f"{op}-after")

    def _has(self, op: str) -> bool:
        return self.ledger.exists() and op in self.ledger.read_text().split()

    def _charged(self) -> Outcome:
        pending = self.kill.point.startswith("cancel")
        return Outcome(Result.ACCEPTED, "p") if pending else Outcome(Result.APPLIED, "p", {"payment_id": "p"})

    async def invoke(self, ctx):
        self._write("charge")
        return self._charged()

    async def status(self, ctx):
        if ctx.key.endswith(".undo"):
            return Outcome(Result.APPLIED if self._has("refund") else Result.NOT_FOUND)
        if self._has("cancel"):
            return Outcome(Result.NOT_APPLIED)
        return self._charged() if self._has("charge") else Outcome(Result.NOT_FOUND)

    async def cancel(self, ctx):
        if not self.kill.point.startswith("cancel"):
            return self._charged()
        self._write("cancel")
        return Outcome(Result.NOT_APPLIED)

    async def compensate(self, ctx):
        self._write("refund")
        return Outcome(Result.APPLIED, "r")


class MortalProcessor(Processor):
    def __init__(self, killer, *args):
        super().__init__(*args)
        self.kill = killer

    def process(self, state, events, now, **options):
        ending = any(e.get("value", {}).get("status") == "cancelled" for e in events if e["kind"] == "input")
        name = "last" if ending else "first"
        self.kill(f"{name}-pass-before")
        result = super().process(state, events, now, **options)
        self.kill(f"{name}-pass-after")
        return result


async def main() -> None:
    address, folder, point, namespace = sys.argv[1:]
    killer = Killer(Path(folder), point)
    catalog = Catalog(list(CATALOG.facts.values()), FAST, list(CATALOG.goals.values()))
    provider = LedgerProvider(killer)
    processor = MortalProcessor(killer, catalog, RegoEngine(RULES, verify=False))  # faster tasks: not the build
    activities = Activities(processor, dict.fromkeys(CATALOG.tasks, provider), "s" * 32)
    async with worker(
        await Client.connect(address, namespace=namespace), activities, task_queue=point, versioned=False
    ):
        await asyncio.Event().wait()


if __name__ == "__main__":
    asyncio.run(main())
