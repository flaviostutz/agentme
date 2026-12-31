"""Limits of what an event may carry into a session.

A session is stored as one document with a size limit, and text that cannot be written as UTF-8 cannot
be read back, so both are stopped where events come in. A party's report is trimmed and cleaned, never
refused: it may tell about an effect. A person or a source system is told what is wrong.
"""

import hashlib
import json
from typing import Any

from rulesaga.app.facts.naming import InvalidFactError

MAX_REF = 400  # characters of a party's reference that are stored and sent back to the connector
MAX_FULL_REF = 5_000  # characters of a longer one that are kept for an operator
MAX_EVIDENCE_TEXT = 500
MAX_TARGET = 300  # an instance id
MAX_ACTOR = 64
MAX_EVENT_ID = 256
MAX_NAME = 200  # a fact name
MAX_PROBLEM = 300  # what is said about a message that cannot be taken: it may quote the message
MAX_REJECTED = 100  # messages shown one by one; later ones are counted
MAX_PER_ISSUE = 20
MORE = "more"  # key of the count of rejected messages that are not shown
MAX_UNTAG = 10
_DIGEST = 16


def clean(value: Any) -> Any:
    """The same JSON value with characters that are not valid UTF-8 replaced by `?`."""
    return json.loads(json.dumps(value, ensure_ascii=False).encode("utf-8", "replace"))


def check_text(value: Any, what: str = "value") -> None:
    """Raise InvalidFactError for what cannot be stored and read back."""
    try:
        json.dumps(value, ensure_ascii=False, allow_nan=False).encode()
    except (UnicodeEncodeError, ValueError, RecursionError) as error:
        msg = f"{what} holds characters or numbers that cannot be stored: {type(error).__name__}"
        raise InvalidFactError(msg) from error


def short_ref(external_id: str) -> str:
    """A reference within the limit; different long ones stay different."""
    if len(external_id) <= MAX_REF:
        return external_id
    digest = hashlib.sha256(external_id.encode("utf-8", "replace")).hexdigest()[:_DIGEST]
    return f"{external_id[: MAX_REF - _DIGEST - 1]}~{digest}"


def bounded(event: dict[str, Any]) -> dict[str, Any]:
    """The event as a session takes it; raises InvalidFactError unless a party reported it."""
    return _report(event) if event.get("kind") == "outcome" else _request(event)


def _report(event: dict[str, Any]) -> dict[str, Any]:
    event = dict(event)
    if event.get("output") is not None:
        try:
            json.dumps(event["output"], allow_nan=False)
        except (TypeError, ValueError, RecursionError) as error:
            event["output"], event["unreadable"] = None, f"reply is not JSON: {type(error).__name__}"
    if event.get("external_id") is not None:
        event["external_id"] = str(event["external_id"])[:MAX_FULL_REF]
    if event.get("detail") is not None:
        event["detail"] = str(event["detail"])[:MAX_EVIDENCE_TEXT]
    return clean(event)


def _request(event: dict[str, Any]) -> dict[str, Any]:
    check_text(event, str(event.get("kind", "event")))
    limits = {"evidence": MAX_EVIDENCE_TEXT, "instance": MAX_TARGET, "id": MAX_EVENT_ID, "name": MAX_NAME}
    for key, limit in limits.items():
        if len(str(event.get(key) or "")) > limit:
            msg = f"{key} is longer than {limit} characters"
            raise InvalidFactError(msg)
    if isinstance(event.get("tags"), list) and len(event["tags"]) > MAX_UNTAG:
        msg = f"more than {MAX_UNTAG} tags"
        raise InvalidFactError(msg)
    trimmed = {"actor": MAX_ACTOR, "text": MAX_EVIDENCE_TEXT}
    return {**event, **{key: str(event[key])[:limit] for key, limit in trimmed.items() if event.get(key)}}


def raise_issue(state: dict[str, Any], name: str, key: str, event: dict[str, Any]) -> None:
    """Add to an issue of a session; bad messages in any number must not fill the session.

    A report about an unknown task is always given its own key: it may tell about an effect.
    """
    issue = state["issues"].setdefault(name, {})
    kind = str(event.get("kind", ""))
    rejected = kind.endswith("_rejected") or kind in ("invalid_input", "input_not_stored", "unknown_event")
    if rejected and key not in issue and len(issue) >= MAX_REJECTED:
        count = issue.get(MORE, [{"count": 0}])[0]["count"] + 1
        issue[MORE] = [{"kind": "more_rejected", "count": count}]
        return
    events = issue.setdefault(key, [])
    if event not in events and len(events) < MAX_PER_ISSUE:
        events.append(event)
