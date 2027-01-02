"""Calls as a pass returns them, and filled in from the state for whoever runs them.

A pass returns the state and, next to it, what to call. Repeating there what the state already holds could
make the result too large for the runtime, so a call only says which operation of which task instance.
"""

from typing import Any

Call = dict[str, Any]
_UNDOING = ("compensate", "poll_undo")  # their idempotency key differs from the one of the request


def slim_call(instance: dict[str, Any], op: str) -> Call:
    """A call as a pass returns it."""
    return {"op": op, "instance": instance["id"], "type": instance["type"]}


def setting_of(call: Call) -> str:
    """Key of the activity settings of a call."""
    return f"{call['type']}:{call['op']}"


def fill_call(call: Call, state: dict[str, Any], settings: dict[str, dict[str, Any]]) -> Call:
    """The whole command of a call, from the state it was decided on."""
    instance = state["instances"][call["instance"]]
    return {
        **call,
        "item": instance["item"],
        "settings": settings[setting_of(call)],
        "session_id": state["session_id"],
        "params": instance["params"],
        "external_id": instance.get("external_id"),
        "key": f"{instance['id']}.undo" if call["op"] in _UNDOING else instance["id"],
        "seq": len(instance["evidence"]),
    }
