"""The operations facade over a server double; the real queries are covered by the integration tests."""

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import TYPE_CHECKING, cast

import pytest

from support import CATALOG, CONFIG, Case, order
from temposaga.adapters.temporal.operations import (
    ActorRequiredError,
    GrewError,
    Operations,
    RefusedError,
)

if TYPE_CHECKING:
    from temporalio.client import Client

    from temposaga.adapters.temporal.runtime import Sessions


class Listing:
    def __init__(self, items):
        self.items, self.current_page, self.next_page_token = items, items, b"more"

    async def fetch_next_page(self):
        return None

    async def __aiter__(self):
        for item in self.items:
            yield item


def listed(session_id, *found):
    attributes = SimpleNamespace(get=lambda key: list(found) if key.name == "SrLabels" else "none")
    status = SimpleNamespace(name="RUNNING")
    return SimpleNamespace(
        id=session_id, typed_search_attributes=attributes, status=status, start_time=datetime(2026, 1, 1, tzinfo=UTC)
    )


class FakeClient:
    def __init__(self, items):
        self.items, self.queries = items, []

    def list_workflows(self, query, **_page):
        self.queries.append(query)
        return Listing(self.items)

    async def count_workflows(self, query):
        self.queries.append(query)
        return SimpleNamespace(count=len(self.items))


class FakeSessions:
    def __init__(self):
        self.case, self.sent = Case(), []
        self.case.input(order())

    async def state(self, session_id):
        return self.case.state

    async def send(self, session_id, event):
        self.sent.append((session_id, event["kind"], event["actor"]))
        return event["id"]


def operations(*items):
    built = Operations(cast("Client", FakeClient(list(items))), CATALOG, CONFIG, inputs=())
    built.sessions = cast("Sessions", FakeSessions())
    return built


def test_search_builds_a_query_from_checked_labels_and_pages():
    ops = operations(listed("o1", "status:running"))
    found = asyncio.run(ops.search(["tag.order_id:o1"], "goal.order.completed"))
    assert found["items"][0]["labels"] == ["status:running"]
    assert found["next"]
    assert ops.client.queries[0] == (
        "WorkflowType='StatefulSession' AND ExecutionStatus='Running' "
        'AND SrLabels = "tag.order_id:o1" AND SrGoal = "goal.order.completed"'
    )
    with pytest.raises(ValueError, match="label holds only"):
        asyncio.run(ops.count(['x" OR ExecutionStatus="Completed']))


def test_bulk_does_only_safe_actions_and_refuses_a_grown_match():
    ops = operations(listed("o1"), listed("o2"), listed("o3"))
    with pytest.raises(RefusedError):
        asyncio.run(ops.bulk("approve", actor="ana", confirm_count=3))
    with pytest.raises(GrewError):
        asyncio.run(ops.bulk("pause", actor="ana", confirm_count=2))
    with pytest.raises(ActorRequiredError):
        asyncio.run(ops.bulk("pause", actor="", confirm_count=3))
    done = asyncio.run(ops.bulk("claim", actor="ana", confirm_count=3))
    assert done == {"done": ["o1", "o2", "o3"], "refused": []}
    assert asyncio.run(ops.bulk_preview())["count"] == 3


def test_provider_report_counts_waiting_failing_and_held():
    ops = operations(
        listed("o1", "waiting:task.payment.charge", "failing:task.payment.charge"),
        listed("o2", "waiting:task.payment.charge", "held:task.payment.charge:submit"),
    )
    found = asyncio.run(ops.providers())["tasks"]["task.payment.charge"]
    assert (found["waiting"], found["failing"], found["held"]) == (2, 1, 1)
    assert found["oldest"]


def test_impact_rejected_and_actions():
    ops = operations(listed("o1"))
    assert asyncio.run(ops.impact())["tasks"]["task.payment.charge"]["params"] == {"amount_minor": 1000}
    assert asyncio.run(ops.rejected()) == []
    with pytest.raises(RefusedError):
        asyncio.run(ops.act("o1", "tag", actor="ana", tags={"order_id": "x"}))
    asyncio.run(ops.act("o1", "pause", actor="ana"))
    assert ops.sessions.sent == [("o1", "pause", "ana")]
    with pytest.raises(RefusedError):
        asyncio.run(ops.stop("task.app.nope", actor="ana"))
    with pytest.raises(RefusedError):
        asyncio.run(ops.reindex(actor="ana", rate=0))
