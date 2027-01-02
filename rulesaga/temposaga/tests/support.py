"""Shared helpers: the example case and a driver for the processor."""

import asyncio
import os
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from google.protobuf.duration_pb2 import Duration
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.models import MODELS as CATALOG
from temporalio.api.workflowservice.v1 import RegisterNamespaceRequest
from temporalio.client import Client
from temporalio.service import RPCError
from temporalio.testing import WorkflowEnvironment

from regosaga import fingerprint, load_data
from regosaga import write_manifest as write_records
from temposaga import compat
from temposaga.adapters.connectors.rules import RegoEngine
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.config import TempoConfig
from temposaga.adapters.temporal.runtime import Sessions, worker
from temposaga.app.evaluation.calls import fill_call
from temposaga.app.evaluation.monitor import facts_of, stuck
from temposaga.app.evaluation.processor import Processor, new_state

SCENARIOS = Path(__file__).parents[2] / "examples" / "order-payment" / "tests" / "order_payment"
# what a build records and the engine needs to start
BUILT = {"catalog": CATALOG.digest(), "depends_on": {"task.payment.charge": ["task.approval.review"]}}
RULES = Path(__file__).parents[2] / "examples" / "order-payment" / "order_payment"
DATA = load_data(RULES)
ENGINE = RegoEngine(RULES, data=DATA)
UNBUILT = RegoEngine(RULES, processes=1, verify=False, data=DATA)
SECRET = "test-secret-test-secret-test-secret"
CONFIG = TempoConfig(app="rulesaga")


def write_manifest(rules_dir: Path, records: dict[str, Any] | None = None) -> None:
    """A manifest as `temposaga build` writes it; `records` hold the catalog digest and what rules say."""
    derived = dict(records or {})
    if (catalog := derived.pop("catalog", None)) is not None:
        app = compat.session_app_digest(rules_dir, derived.get("depends_on", {}))
        derived = {
            "build": compat.build_of(app, catalog, compat.library_digest(), "regorus"),
            "engine": "regorus",
            **derived,
        }
    write_records(rules_dir, derived)


def key(session: str, event: str, gen: int = 1, domain: str = "payment.charge", item: str = "o1", **params: Any) -> str:
    """Idempotency key of a task of the example case; without params, of a payment of `order()`."""
    return f"{session}.{event}.{domain}.{item}.{gen}-{fingerprint(params or {'amount_minor': 1000})}"


@asynccontextmanager
async def running(provider, catalog=CATALOG, runtime=None, activities=Activities):
    """The example case on a server that skips waiting time."""
    connectors = {"task.payment.charge": provider, "task.approval.review": ApprovalDesk()}
    engine = ENGINE if catalog is CATALOG else UNBUILT
    served = activities(Processor(catalog, engine), connectors, SECRET)
    async with (
        await WorkflowEnvironment.start_time_skipping(runtime=runtime) as env,
        worker(env.client, served, CONFIG, search_attributes=False, versioned=False),
    ):
        yield env, Sessions(env.client, CONFIG, search_attributes=False)


@asynccontextmanager
async def real_server():
    """A client of a server that lists workflows and enforces limits: its own, or the one in TEMPORAL_ADDRESS.

    On a shared server each use gets its own namespace, so that session ids never meet.
    """
    address = os.environ.get("TEMPORAL_ADDRESS")
    if not address:
        async with await WorkflowEnvironment.start_local(dev_server_log_level="never") as env:
            yield env.client
        return
    yield await new_namespace(address)


async def new_namespace(address: str) -> Client:
    name = f"test-{uuid.uuid4().hex[:8]}"
    admin = await Client.connect(address)
    day = Duration(seconds=86_400)
    await admin.workflow_service.register_namespace(
        RegisterNamespaceRequest(namespace=name, workflow_execution_retention_period=day)
    )
    client = await Client.connect(address, namespace=name)
    for _ in range(120):  # the server learns about a namespace after a while
        try:
            handle = await client.start_workflow("probe", id="probe", task_queue="probe")
            await handle.terminate()
            break
        except RPCError:
            await asyncio.sleep(0.5)
    return client


def order(amount: int = 1000, status: str = "open") -> dict[str, Any]:
    return {"order_id": "o1", "amount_minor": amount, "status": status}


class Case:
    """One session driven directly through the processor."""

    def __init__(self, engine=ENGINE, session: str = "ord-1", catalog=CATALOG, **options) -> None:
        self.catalog = catalog
        if engine is ENGINE and catalog is not CATALOG:
            engine = UNBUILT  # a test that changes the catalog, which the engine refuses for a real build
        self.processor = Processor(catalog, engine, **options)
        self.state = new_state(session)
        self.commands: list[dict[str, Any]] = []
        self.polls: list[dict[str, Any]] = []
        self.wake_at = None
        self.metrics: list[list[Any]] = []
        self.now = 0
        self.count = 0

    def run(self, *events: dict[str, Any], at: int | None = None) -> list[tuple[str, str]]:
        """Process events; return the (op, task domain) of the commands."""
        self.now = self.now + 1 if at is None else at
        result = self.processor.process(self.state, list(events), self.now)
        self.state, self.wake_at = result["state"], result["wake_at"]
        self.metrics += result["metrics"]
        commands = [fill_call(call, self.state, result["settings"]) for call in result["commands"]]
        self.polls = [fill_call(call, self.state, result["settings"]) for call in result["polls"]]
        self.commands += commands
        return [(c["op"], c["type"].split(".")[1]) for c in commands]

    def event(self, **fields: Any) -> dict[str, Any]:
        self.count += 1
        return {"id": f"e{self.count}", **fields}

    def input(self, value: dict[str, Any], name: str = "input.order.details", at: int | None = None):
        return self.run(self.event(kind="input", name=name, value=value), at=at)

    def instance(self, domain: str = "payment.charge", gen: int = 1) -> str:
        found = [i for i in self.state["instances"].values() if i["type"] == f"task.{domain}" and i["gen"] == gen]
        return found[0]["id"]

    def outcome(
        self, op: str, result: str, domain: str = "payment.charge", gen: int = 1, at: int | None = None, **extra
    ):
        instance = self.instance(domain, gen)
        return self.run(self.event(kind="outcome", instance=instance, op=op, status=result, **extra), at=at)

    def paid(self, external_id: str = "p1", at: int | None = None):
        return self.outcome("reply", "completed", external_id=external_id, output={"payment_id": external_id}, at=at)

    def approve(self, decision: str = "approved", gen: int = 1):
        data = {"decision": decision, "approver": "boss"}
        return self.outcome("reply", "completed", "approval.review", gen, external_id="a1", output=data)

    @property
    def facts(self) -> dict[str, Any]:
        return facts_of(self.state, self.catalog)

    def counted(self, metric: str, /, **labels: str) -> list[int]:
        """Values of the metric records of a name that carry these labels, in order."""
        return [r[1] for r in self.metrics if r[0] == metric and labels.items() <= r[2].items()]

    def stuck(self, at: int | None = None) -> list[str]:
        return stuck(self.state, self.catalog, self.now if at is None else at)

    def issues(self) -> dict[str, Any]:
        """Aggregates with open issues, each with its issue facts."""
        found = {
            aggregate: {name: items for name, items in facts.items() if items}
            for aggregate, facts in self.facts["issue"].items()
        }
        return {aggregate: facts for aggregate, facts in found.items() if facts}
