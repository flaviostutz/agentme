"""A worker that kills itself once, at a chosen point, next to a provider that is not idempotent."""

import asyncio
import dataclasses
import os
import signal
import sys
from pathlib import Path

from order_payment.models import MODELS as CATALOG
from temporalio.client import Client

from regosaga import load_data
from support import RULES
from temposaga.adapters.connectors.rules import RegoEngine
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.config import TempoConfig
from temposaga.adapters.temporal.runtime import worker
from temposaga.app.evaluation.processor import Processor
from temposaga.app.facts.catalog import OPERATIONS, Catalog, Operation
from temposaga.app.saga.contract import ExecutionResult, Status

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

    def _charged(self) -> ExecutionResult:
        pending = self.kill.point.startswith("cancel")
        return (
            ExecutionResult(Status.PENDING, "p")
            if pending
            else ExecutionResult(Status.COMPLETED, "p", {"payment_id": "p"})
        )

    async def submit(self, ctx):
        self._write("charge")
        return self._charged()

    async def poll(self, ctx):
        if ctx.key.endswith(".undo"):
            return ExecutionResult(Status.COMPLETED if self._has("refund") else Status.NOT_FOUND)
        if self._has("cancel"):
            return ExecutionResult(Status.NO_EFFECT)
        return self._charged() if self._has("charge") else ExecutionResult(Status.NOT_FOUND)

    async def cancel(self, ctx):
        if not self.kill.point.startswith("cancel"):
            return self._charged()
        self._write("cancel")
        return ExecutionResult(Status.NO_EFFECT)

    async def compensate(self, ctx):
        self._write("refund")
        return ExecutionResult(Status.COMPLETED, "r")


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
    catalog = Catalog(list(CATALOG.facts.values()), FAST, list(CATALOG.goals.values()), CATALOG.data_models)
    provider = LedgerProvider(killer)
    processor = MortalProcessor(
        killer, catalog, RegoEngine(RULES, verify=False, data=load_data(RULES))
    )  # faster tasks: not the build
    activities = Activities(processor, dict.fromkeys(CATALOG.tasks, provider), "s" * 32)
    async with worker(
        await Client.connect(address, namespace=namespace),
        activities,
        TempoConfig(app=point, pass_timeout=3),
        versioned=False,
    ):
        await asyncio.Event().wait()


if __name__ == "__main__":
    asyncio.run(main())
