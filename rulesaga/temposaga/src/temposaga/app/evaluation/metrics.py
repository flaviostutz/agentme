"""What one processing pass did, as metric records: derived from the state before and after, and its events.

Pure: nothing is sent from here.
"""

import json
from collections.abc import Iterator
from typing import Any

from regosaga import FACT_TYPES, facts_of_type, split_name
from temposaga.app.evaluation.views import State, issues_of, project
from temposaga.app.facts.catalog import Catalog
from temposaga.app.facts.metrics import Record
from temposaga.app.saga.step import HAPPENED, Step, kinds, step_of

# `data` is not in the facts of a session
_COUNTED = tuple(kind for kind in FACT_TYPES if kind != "data")
_ITEMS = ("reply", "task", "lifecycle", "issue", "timer")  # their facts are `{item: value}`
_OPERATOR = ("approve", "settle", "resolve", "undo", "reopen", "retry", "pause", "resume", "release_stop")


def derive(catalog: Catalog, before: State, after: State, events: list[Any], now: int) -> list[Record]:
    """Records of the events, tasks, facts, issues and timers of a pass."""
    return [
        *_signals(catalog, before, after, events),
        *_tasks(catalog, before, after, now),
        *_replies(before, after, events),
        *_facts(catalog, before, after),
        *_issues(catalog, before, after),
        *_timers(before, after),
        ["workflow_state_size", len(json.dumps(after)), {}],
    ]


def _signals(catalog: Catalog, before: State, after: State, events: list[Any]) -> Iterator[Record]:
    seen = set(before.get("seen", []))
    for event in events:
        if not isinstance(event, dict) or event.get("kind") == "check" or event.get("id") in seen:
            continue
        seen.add(event.get("id"))
        yield ["signals_received_total", 1, _signal_labels(catalog, after, event)]


def _signal_labels(catalog: Catalog, state: State, event: dict[str, Any]) -> dict[str, str]:
    """Only words of the engine and the catalog: a caller can send anything."""
    kind, name, status, channel = str(event.get("kind")), "unknown", "none", "none"
    if kind == "input":
        given = event.get("name")
        name = given if isinstance(given, str) and given in catalog.facts else "unknown"
    elif kind == "outcome":
        kind, op = "reply", event.get("op")
        instance = state["instances"].get(str(event.get("instance", "")).removesuffix(".undo"))
        if instance:
            name = f"reply.{split_name(instance['type'])[1]}"
        status = str(event.get("status"))
        channel = "webhook" if op == "reply" else str(op)
    elif kind in _OPERATOR:
        kind, name = "operator", kind
    else:
        kind = "other"
    return {"kind": kind, "name": name, "status": status, "channel": channel}


def _tasks(catalog: Catalog, before: State, after: State, now: int) -> Iterator[Record]:
    for key, instance in after["instances"].items():
        old = before["instances"].get(key)
        labels = {"task_type": instance["type"]}
        seen, known = kinds(instance), kinds(old) if old else set()
        new = seen - known
        outcomes = [] if old else ["created"]
        if "completed" in new:
            outcomes.append("done")
            yield ["task_duration", max(0, now - instance["created_at"]), labels]
        if "undo_completed" in new:
            outcomes.append("compensated")
        if "settled" in new:
            outcomes.append("settled")
        # never happened: nothing had to be compensated
        if _gone(catalog, instance) and not (old and _gone(catalog, old)) and not seen & {*HAPPENED, "settled"}:
            outcomes.append("cancelled")
        if "approved" in new and "submitted" not in known:
            yield ["task_approval_duration", max(0, now - instance["created_at"]), labels]
        for outcome in outcomes:
            yield ["task_total", 1, {**labels, "outcome": outcome}]
    # a task retired before it was ever sent leaves the state
    for key, old in before["instances"].items():
        if key not in after["instances"] and not _gone(catalog, old):
            yield ["task_total", 1, {"task_type": old["type"], "outcome": "cancelled"}]


# evidence of a send, and the answers of the provider that end it
_SENDS = {
    "submit": ("submitted", {"completed", "partial", "no_effect", "refused"}),
    "compensate": ("undo_submitted", {"undo_completed", "undo_refused", "undo_partial"}),
}


def _replies(before: State, after: State, events: list[Any]) -> Iterator[Record]:
    """How long each provider took from the first send to its first final answer."""
    channels = {
        event.get("id"): "webhook" if event.get("op") == "reply" else str(event.get("op"))
        for event in events
        if isinstance(event, dict) and event.get("kind") == "outcome"
    }
    for key, instance in after["instances"].items():
        known = kinds(before["instances"][key]) if key in before["instances"] else set()
        for op, (send, final) in _SENDS.items():
            if known & final:
                continue
            sent = next((e["at"] for e in instance["evidence"] if e["kind"] == send), None)
            answer = next((e for e in instance["evidence"] if e["kind"] in final), None)
            # an answer that no provider gave, such as an operator accepting a part, has no channel
            if sent is not None and answer and answer["event"] in channels:
                labels = {"task_type": instance["type"], "op": op, "channel": channels[answer["event"]]}
                yield ["task_reply_duration", max(0, answer["at"] - sent), labels]


def _gone(catalog: Catalog, instance: dict[str, Any]) -> bool:
    return instance["retired"] and step_of(instance, catalog.tasks[instance["type"]]) is Step.SETTLED


def flat_facts(catalog: Catalog, state: State) -> dict[str, dict[str, Any]]:
    """Every fact of a session by type, one entry per fact or per item."""
    facts = project(state, catalog, state.get("outputs", {}), state.get("timers", {}))
    found: dict[str, dict[str, Any]] = {kind: {} for kind in _COUNTED}
    for kind in _COUNTED:
        for name, value in facts_of_type(facts, kind):
            keyed = name in catalog.facts and catalog.facts[name].keyed
            if kind in _ITEMS or keyed:
                found[kind] |= {f"{name}[{item}]": part for item, part in value.items()}
            else:
                found[kind][name] = value
    return found


def _facts(catalog: Catalog, before: State, after: State) -> Iterator[Record]:
    old, new = flat_facts(catalog, before), flat_facts(catalog, after)
    for kind in _COUNTED:
        was, now = old[kind], new[kind]
        yield ["rule_facts_active_size", len(now), {"type": kind}]
        changes = {
            "inserted": len(now.keys() - was.keys()),
            "updated": sum(1 for name in now.keys() & was.keys() if now[name] != was[name]),
            "removed": len(was.keys() - now.keys()),
        }
        for op, count in changes.items():
            yield ["rule_facts_changes_size", count, {"type": kind, "op": op}]


def _raised(catalog: Catalog, state: State) -> set[tuple[str, str, str]]:
    return {
        (name, key, str(event.get("kind")))
        for name, items in issues_of(state, catalog).items()
        for key, item in items.items()
        for event in item["events"]
    }


def _issues(catalog: Catalog, before: State, after: State) -> Iterator[Record]:
    for _, _, kind in sorted(_raised(catalog, after) - _raised(catalog, before)):
        yield ["issue_raised_total", 1, {"kind": kind}]


def _timers(before: State, after: State) -> Iterator[Record]:
    for name, items in after.get("timers", {}).items():
        for item, timer in items.items():
            old = before.get("timers", {}).get(name, {}).get(item, {})
            fired = timer.get("fired_at") is not None
            if fired and (old.get("fired_at") is None or old.get("started_at") != timer.get("started_at")):
                yield ["timer_fired_total", 1, {"name": name}]
