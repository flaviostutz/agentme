"""What operators change on a session: pause, claims, notes, tags, and calls that stops hold back."""

from collections.abc import Mapping
from typing import Any

from rulesaga.app.evaluation.bounds import (
    MAX_ACTOR,
    MAX_EVIDENCE_TEXT,
    MAX_PROBLEM,
    MAX_TARGET,
    raise_issue,
)
from rulesaga.app.facts.catalog import Catalog
from rulesaga.app.facts.naming import INGEST_ISSUES, InvalidFactError
from rulesaga.app.operations.labels import MAX_TAGS, check_tag
from rulesaga.app.saga.step import FAILED, HAPPENED, kinds, partial_wanted

Event = dict[str, Any]
State = dict[str, Any]

KINDS = ("pause", "resume", "retry", "claim", "release", "note", "tag", "untag")
TIMER_WAKE = 3600  # a session held by a stop looks again after this, even when nobody releases it
MAX_NOTES = 20
MAX_NOTE = 300
MAX_AUDIT = 100
UNDONE = "undone by an operator"  # reason of a task retired by `undo`


def wait_for(state: State, now: int) -> None:
    """Stop the timers, once, however many reasons there are."""
    if state["wait_since"] is None:
        state["wait_since"] = now


def thaw(state: State, now: int) -> None:
    """Let the timers run again, each with the time it had left."""
    since = state["wait_since"]
    if since is None:
        return
    for items in state["timers"].values():
        for timer in items.values():
            if timer.get("fired_at") is None:
                timer["started_at"] += max(0, now - max(since, timer["started_at"]))
    state["wait_since"] = None


def held_call(state: State, instance: dict[str, Any], op: str, stops: Mapping[str, int]) -> bool:
    """Note and tell that a stop forbids this call."""
    stop = f"{instance['type']}:{op}"
    epoch = stops.get(stop)
    if epoch is None or state["released"].get(stop) == epoch:
        return False
    state["blocked"][instance["id"]] = {"type": instance["type"], "op": op}
    return True


def undo_problem(state: State, instance: dict[str, Any], catalog: Catalog) -> str:
    """Why an operator cannot undo the effect of a task; empty when it can be done."""
    if not state["sealed"] and not partial_wanted(instance):
        return "no goal was reached yet, so the rules would ask for it again: change the facts instead"
    task = catalog.tasks[instance["type"]]
    seen = kinds(instance)
    if instance["retired"]:
        problem = "it was already undone or dropped"
    elif not seen & HAPPENED:
        problem = "its effect is not known to exist"
    elif task.effect != "mutating":
        problem = f"the effect of a {task.effect} task cannot be undone"
    elif not task.supports_compensate:
        problem = "its task type cannot compensate"
    elif "final" in seen:
        problem = "the effect is past its point of no return"
    else:
        problem = _dependents(state, instance["type"], catalog)
    return problem


def _dependents(state: State, task: str, catalog: Catalog) -> str:
    """Effects that were built on this one must be undone first, as when a goal unwinds them."""
    for other in state["instances"].values():
        needs = catalog.tasks[other["type"]]
        holds = needs.effect == "mutating" and not needs.allows_upstream_undo_first
        if other["retired"] or not holds or task not in other["needs"]:
            continue
        seen = kinds(other)
        if seen & HAPPENED or ("submitted" in seen and not seen & FAILED):
            return f"undo {other['id']} first: it depends on this task"
    return ""


def add_tags(state: State, event: Event, catalog: Catalog) -> None:
    """Merge tags; one that cannot be taken is reported and the others are kept."""
    problems = []
    tags = event.get("tags")
    for key, value in tags.items() if isinstance(tags, dict) else ():
        try:
            check_tag(key, value)
        except InvalidFactError as error:
            problems.append(str(error))
            continue
        if key in catalog.tags:
            problems.append(f"tag {key} is read from facts and cannot be given")
        elif key not in state["tags"] and len(state["tags"]) >= MAX_TAGS:
            problems.append(f"more than {MAX_TAGS} tags")
        else:
            state["tags"][key] = value
    if problems:
        said = "; ".join(sorted(set(problems)))[:MAX_PROBLEM]
        raise_issue(state, INGEST_ISSUES, event["id"], {"kind": "tag_rejected", "event": event["id"], "detail": said})


def audited(record: Mapping[str, Any], event: Event, now: int, target: str) -> list[dict[str, Any]]:
    """Who decided what, on a session or a task instance: the newest entries only."""
    evidence = event.get("evidence")
    entry = {
        "kind": event["kind"],
        "at": now,
        "actor": str(event.get("actor", ""))[:MAX_ACTOR],
        "evidence": str(evidence)[:MAX_EVIDENCE_TEXT] if evidence else None,
        "target": str(target)[:MAX_TARGET],
    }
    return [*record.get("operator", []), entry][-MAX_AUDIT:]


def apply(state: State, event: Event, now: int, catalog: Catalog) -> None:
    """Apply one operator event."""
    kind, actor = event["kind"], str(event.get("actor", ""))[:64]
    if kind == "pause":
        state["paused"] = state["paused"] or {"actor": actor, "at": now}
    elif kind == "resume":
        state["paused"] = None
    elif kind == "claim":
        state["claim"] = {"actor": actor, "at": now}
    elif kind == "release":
        state["claim"] = None
    elif kind == "note":
        state["notes"] = [*state["notes"], {"actor": actor, "at": now, "text": str(event.get("text", ""))[:MAX_NOTE]}]
        del state["notes"][:-MAX_NOTES]
    elif kind == "tag":
        add_tags(state, event, catalog)
    elif kind == "untag":
        for key in event.get("tags") or ():
            state["tags"].pop(key, None)
    state["operator"] = audited(state, event, now, "")
