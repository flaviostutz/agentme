import asyncio
from pathlib import Path
from types import SimpleNamespace
from typing import cast

from temporalio.client import Client, WorkflowHistory
from temporalio.converter import DataConverter
from temporalio.service import RPCError, RPCStatusCode

from stateful_rules.adapters.temporal.history import read_history

SAMPLE = Path(__file__).with_name("history_sample.json").read_text()


class FakeClient:
    """Serves the recorded history of one run, as a server without listing does."""

    data_converter = DataConverter.default

    def get_workflow_handle(self, session_id, run_id=None):
        async def describe():
            return SimpleNamespace(run_id="r1", start_time=1)

        async def fetch_history():
            return WorkflowHistory.from_json(session_id, SAMPLE)

        return SimpleNamespace(describe=describe, fetch_history=fetch_history)

    async def list_workflows(self, query):
        unsupported = "no listing"
        raise RPCError(unsupported, RPCStatusCode.UNIMPLEMENTED, b"")
        yield


def test_history_of_a_saved_sample_still_decodes():
    entries, truncated = asyncio.run(read_history(cast("Client", FakeClient()), "sample"))
    assert truncated is False
    assert next((e["kind"], e["id"]) for e in entries if e["type"] == "event") == ("input", "first")
    assert [e["actor"] for e in entries if e["type"] == "action"] == ["ana"]
    calls = [(e["op"], e.get("outcome")) for e in entries if e["type"] == "call"]
    assert calls[0] == ("request", "accepted")
    goal = next(e for e in entries if e["type"] == "fact" and e["name"] == "goal.order.cancelled")
    assert "input:second" in goal["cause"]
