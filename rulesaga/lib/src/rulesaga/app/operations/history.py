"""Turn what the workflow recorded into a readable history. Pure: the adapter reads the records."""

from typing import Any

ACTIONS = (
    "pause",
    "resume",
    "retry",
    "claim",
    "release",
    "note",
    "tag",
    "untag",
    "approve",
    "settle",
    "resolve",
    "reopen",
    "undo",
)
_HIDDEN = ("check",)  # only asks for a pass


def event_entry(event: dict[str, Any], at: int) -> dict[str, Any] | None:
    """Entry for one event the session received."""
    kind = event.get("kind", "unknown")
    if kind in _HIDDEN:
        return None
    if kind in ACTIONS:
        shown = {k: event[k] for k in ("instance", "evidence", "text", "tags") if event.get(k)}
        return {
            "type": "action",
            "at": at,
            "id": event.get("id"),
            "action": kind,
            "actor": event.get("actor", ""),
            **shown,
        }
    shown = {k: event[k] for k in ("name", "value", "instance", "op", "status", "external_id", "stop") if k in event}
    return {"type": "event", "at": at, "id": event.get("id"), "kind": kind, **shown}


def _facts(state: dict[str, Any] | None) -> dict[str, Any]:
    if not state:
        return {}
    found = {name: envelope["value"] for name, envelope in state["facts"].items()}
    found |= {name: output["value"] for name, output in state["outputs"].items()}
    return found


def fact_entries(
    before: dict[str, Any] | None, after: dict[str, Any], cause: list[str], at: int
) -> list[dict[str, Any]]:
    """Facts that one pass changed, with the events that caused it."""
    old, new = _facts(before), _facts(after)
    return [
        {"type": "fact", "at": at, "name": name, "value": new.get(name), "removed": name not in new, "cause": cause}
        for name in sorted(old.keys() | new.keys())
        if name not in old or name not in new or old[name] != new[name]
    ]


def call_entry(command: dict[str, Any], outcome: dict[str, Any] | None, at: int) -> dict[str, Any]:
    """One connector call; without an outcome it has not ended."""
    entry = {"type": "call", "at": at, "op": command["op"], "instance": command["instance"], "task": command["type"]}
    if outcome:
        entry |= {k: outcome[k] for k in ("status", "external_id", "detail", "log") if outcome.get(k)}
    return entry
