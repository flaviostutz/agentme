"""Rebuild what happened to a session from what Temporal recorded, and nothing else."""

import json
from typing import Any

from temporalio.client import Client, WorkflowHistory
from temporalio.exceptions import TimeoutType
from temporalio.service import RPCError, RPCStatusCode

from temposaga.app.operations.history import call_entry, event_entry, fact_entries

Entry = dict[str, Any]
_FAILED = ("activity_task_failed_event_attributes", "activity_task_timed_out_event_attributes")


async def _runs(client: Client, session_id: str) -> list[str]:
    """Run ids of a session that the server still keeps, oldest first."""
    latest = await client.get_workflow_handle(session_id).describe()
    found = {latest.run_id: latest.start_time}
    try:
        async for item in client.list_workflows(f'WorkflowId="{session_id}"'):
            found[item.run_id] = item.start_time
    except RPCError as error:
        if error.status is not RPCStatusCode.UNIMPLEMENTED:  # a test server without listing
            raise
    return sorted(found, key=found.__getitem__)


class _Run:
    """Reads the events of one run in order."""

    def __init__(self, client: Client) -> None:
        self.client = client
        self.entries: list[Entry] = []
        self.data: list[Entry] = []  # pieces of data facts
        self.carried_state = False  # the run started from the state of an earlier one
        self._state: dict[str, Any] | None = None
        self._pending: dict[int, tuple[str, Any, list[str]]] = {}

    async def _decode(self, payloads: Any) -> list[Any]:
        return await self.client.data_converter.decode(payloads.payloads)

    async def read(self, history: WorkflowHistory) -> None:
        for event in history.events:
            kind = str(event.WhichOneof("attributes"))
            data = getattr(event, kind)
            at = event.event_time.seconds
            if kind == "workflow_execution_started_event_attributes":
                self._state = (await self._decode(data.input))[0].get("state")
                self.carried_state = self._state is not None
            elif kind == "workflow_execution_signaled_event_attributes":
                if entry := event_entry((await self._decode(data.input))[0], at):
                    self.entries.append(entry)
            elif kind == "activity_task_scheduled_event_attributes":
                await self._scheduled(event.event_id, data, at)
            elif kind == "activity_task_completed_event_attributes":
                await self._completed(data, at)
            elif kind in _FAILED:
                await self._failed(data)

    async def _scheduled(self, number: int, data: Any, at: int) -> None:
        args = await self._decode(data.input)
        if data.activity_type.name == "rules:eval":
            cause = [f"{e.get('kind')}:{e.get('id')}" for e in args[2] if e.get("kind") != "check"]
            self._pending[number] = ("pass", None, cause)
        elif data.activity_type.name == "rules:record_data":
            self._pending[number] = ("data", {"at": at, "name": args[0], "piece": args[2], "version": args[3]}, [])
        elif data.activity_type.name.startswith("task:"):  # a connector call
            entry = call_entry(args[0], None, at)
            self.entries.append(entry)
            self._pending[number] = ("call", entry, [args[0].get("settings", {}).get("attempts", 1)])

    async def _completed(self, data: Any, at: int) -> None:
        name, call, cause = self._pending.pop(data.scheduled_event_id, ("", None, []))
        if name == "pass":
            state = (await self._decode(data.result))[0]["state"]
            self.entries += fact_entries(self._state, state, cause, at)
            self._state = state
        elif name == "data":
            self.data.append({**call, **(await self._decode(data.result))[0]})
        elif name == "call":
            outcome = (await self._decode(data.result))[0]
            call |= {k: outcome[k] for k in ("status", "external_id", "detail", "log") if outcome.get(k)}

    async def _failed(self, data: Any) -> None:
        name, call, rest = self._pending.pop(data.scheduled_event_id, ("", None, []))
        if name != "call":
            return
        timeout = data.failure.timeout_failure_info
        if timeout.timeout_type == TimeoutType.SCHEDULE_TO_START and rest == [1]:
            call |= {"status": "not_sent", "detail": "no worker took the call"}
            return
        call |= {"status": "unknown", "detail": "no answer in time, or the worker stopped"}
        if timeout.last_heartbeat_details.payloads:
            call["log"] = (await self._decode(timeout.last_heartbeat_details))[0]


async def _read(client: Client, session_id: str) -> list[_Run]:
    """Every run the server still keeps, oldest first."""
    found = []
    for run_id in await _runs(client, session_id):
        try:
            history = await client.get_workflow_handle(session_id, run_id=run_id).fetch_history()
        except RPCError as error:
            if error.status is not RPCStatusCode.NOT_FOUND:
                raise
            continue  # removed by retention between listing and reading
        run = _Run(client)
        await run.read(history)
        found.append(run)
    return found


async def read_history(client: Client, session_id: str) -> tuple[list[Entry], bool]:
    """All entries, oldest first, and whether older ones are gone."""
    runs = await _read(client, session_id)
    return [entry for run in runs for entry in run.entries], bool(runs and runs[0].carried_state)


async def data_used(client: Client, session_id: str) -> list[Entry]:
    """Each value of a data fact the session was evaluated with, from the time it changed, oldest first.

    Every entry has `at`, `name`, `version` and `value`; None for a fact that is gone. `missing` is set instead of
    `value` when not all pieces were recorded. Values recorded only in runs past their retention are gone.
    """
    found: list[Entry] = []
    pieces: dict[str, list[Entry]] = {}
    for piece in (piece for run in await _read(client, session_id) for piece in run.data):
        if piece["piece"] == 0:
            pieces[piece["name"]] = []
            found.append({key: piece[key] for key in ("at", "name", "version")} | {"missing": True})
        parts = pieces.setdefault(piece["name"], [])
        parts.append(piece)
        if len(parts) == piece["pieces"]:
            entry = next(e for e in reversed(found) if e["name"] == piece["name"])
            entry["value"] = json.loads("".join(part["text"] for part in parts))
            del entry["missing"]
    return found
