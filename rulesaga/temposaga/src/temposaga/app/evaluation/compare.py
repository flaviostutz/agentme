"""Compares what a party has on its books with what sessions believe.

This finds what no answer can show: effects lost by restoring a backup and answers that were wrong but
never contradicted. Differences are returned as events, so the session handles them like any other news.
"""

import hashlib
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from temposaga.app.evaluation.bounds import short_ref
from temposaga.app.evaluation.views import Instance, State
from temposaga.app.facts.catalog import Catalog
from temposaga.app.saga.contract import Effect, Status
from temposaga.app.saga.step import FAILED, HAPPENED, kinds

_KEY_PARTS = 6  # session, first event, aggregate, name, item, generation
Event = dict[str, Any]


def session_of(key: str) -> str | None:
    """Session of an idempotency key; None when this engine did not make the key."""
    parts = key.split(".")
    return parts[0] if len(parts) == _KEY_PARTS else None


def _event(key: str, outcome: str, effect: Effect | None = None, detail: str = "") -> Event:
    external_id = effect.external_id if effect else None
    # the same difference has the same id, so a daily comparison reports it once
    event_id = "cmp-" + hashlib.sha256(f"{key}|{outcome}|{external_id}".encode()).hexdigest()[:24]
    return {
        "id": event_id,
        "kind": "outcome",
        "op": "reply",
        "instance": key,
        "status": outcome,
        "external_id": external_id,
        "output": effect.output if effect else None,
        "compared": True,
        "detail": (effect.detail if effect else None) or detail,
    }


def _known(instance: Instance, effect: Effect) -> Event | None:
    """Difference about an effect that the session knows."""
    seen, key, retired = kinds(instance), instance["id"], instance["retired"]
    refs = {e["external_id"] for e in instance["evidence"] if e["kind"] in HAPPENED and e["external_id"]}
    believed = bool(seen & HAPPENED)
    if effect.status in (Status.COMPLETED, Status.PARTIAL):
        if effect.external_id and refs and short_ref(effect.external_id) not in refs:
            return _event(key, str(effect.status), effect, "a second effect in the party's list")
        if not believed:
            return _event(key, str(effect.status), effect, "found in the party's list")
        if retired and "undo_completed" in seen:
            return _event(f"{key}.undo", "refused", effect, "still stands in the party's list")
    elif believed and not retired and effect.undone:
        return _event(f"{key}.undo", "completed", effect, "undone in the party's list")
    elif believed and not retired and effect.status is not Status.PENDING and not seen & FAILED:
        return _event(key, "no_effect", effect, "failed in the party's list")
    return None


@dataclass(frozen=True)
class Listing:
    """What the lists cover: task types, start of the lists and the moment they were read."""

    types: frozenset[str]
    since: int
    at: int


def compare(state: State, effects: Iterable[Effect], catalog: Catalog, listing: Listing) -> list[Event]:
    """Events for one session: what the lists show that the session does not know.

    News younger than the visibility delay is left for the next comparison. What an operator settled
    stays settled.
    """
    instances = {i["id"]: i for i in state["instances"].values() if i["type"] in listing.types}

    def comparable(instance: Instance) -> bool:
        latest = listing.at - catalog.tasks[instance["type"]].visibility_delay
        return "settled" not in kinds(instance) and all(e["at"] <= latest for e in instance["evidence"])

    events, listed = [], set()
    for effect in effects:
        listed.add(effect.key)
        instance = instances.get(effect.key)
        if effect.key not in state["instances"]:
            # also a failed or undone one: its key must not be used again
            events.append(_event(effect.key, str(effect.status), effect, "found in the party's list"))
        elif instance and comparable(instance) and (event := _known(instance, effect)):
            events.append(event)
    for key, instance in instances.items():
        sent = [e["at"] for e in instance["evidence"] if e["kind"] == "submitted"]
        in_range = sent and sent[0] >= listing.since + catalog.tasks[instance["type"]].visibility_delay
        believed = not instance["retired"] and kinds(instance) & HAPPENED
        if key not in listed and believed and in_range and comparable(instance):
            events.append(_event(key, "not_found", detail="missing in the party's list"))
    return events
