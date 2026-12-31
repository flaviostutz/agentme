"""The record of each task instance, and what every part of a pass needs to change it."""

import json
from typing import Any

from rulesaga.app.evaluation.ports import RulesEngine
from rulesaga.app.evaluation.views import Instance, State
from rulesaga.app.facts.catalog import Catalog, TaskType
from rulesaga.app.saga.step import kinds

Event = dict[str, Any]
Command = dict[str, Any]

REPEATABLE = ("pending", "not_found", "unknown", "cancel_unknown", "undo_pending")
MAX_ANOMALIES = 20  # per task instance; later ones are only counted
MAX_EVIDENCE = 60  # per task instance; repetitions in the middle are dropped
MAX_DETAIL = 300  # characters of a party's own message


def copy_state(state: State) -> State:
    """States are plain JSON, which copies many times faster this way than with copy.deepcopy."""
    return json.loads(json.dumps(state))


def blank() -> Instance:
    """Fields of a task instance before anything is known about it."""
    empty: Instance = {"params": {}, "rule": "", "keys": {}, "retired": False, "reason": None, "evidence": []}
    empty["needs"] = []  # task types this one was built on
    return {**empty, "anomalies": [], "attempts": 0, "checked": {}, "external_id": None, "repeats": False}


def said(event: Event) -> dict[str, Any]:
    """The party's own message or the exception of the call, when there is one."""
    detail = event.get("detail")
    said: dict[str, Any] = {"detail": str(detail)[:MAX_DETAIL]} if detail else {}
    return {**said, "raised": True} if event.get("raised") else said


def add_evidence(
    instance: Instance, kind: str, event: str, now: int, external_id: str | None = None, **said: Any
) -> None:
    latest = instance["evidence"][-1] if instance["evidence"] else None
    same = latest and latest["kind"] == kind and latest.get("external_id") == external_id
    if kind in REPEATABLE and same and latest.get("raised") == said.get("raised"):
        return
    instance["evidence"].append({"kind": kind, "event": event, "at": now, "external_id": external_id, **said})
    if len(instance["evidence"]) > MAX_EVIDENCE:
        _trim(instance)


def _trim(instance: Instance) -> None:
    """Keep the newest half, and the first and last entry of each kind: steps depend on nothing else."""
    evidence = instance["evidence"]
    first = {e["kind"]: n for n, e in reversed(list(enumerate(evidence)))}
    last = {e["kind"]: n for n, e in enumerate(evidence)}
    kept = {*first.values(), *last.values(), *range(len(evidence) - MAX_EVIDENCE // 2, len(evidence))}
    instance["trimmed"] = instance.get("trimmed", 0) + len(evidence) - len(kept)
    instance["evidence"] = [evidence[n] for n in sorted(kept)]


def add_anomaly(instance: Instance, kind: str, event: str, now: int, **detail: Any) -> None:
    """Something a person must look at; the same problem is noted once."""
    known = ({k: v for k, v in a.items() if k not in ("event", "at")} for a in instance["anomalies"])
    if {"kind": kind, **detail} in known:
        return
    if len(instance["anomalies"]) < MAX_ANOMALIES:
        instance["anomalies"].append({"kind": kind, "event": event, "at": now, **detail})
    else:
        instance["suppressed"] = instance.get("suppressed", 0) + 1


class Ledger:
    """The catalog and the ruleset a pass works with."""

    catalog: Catalog
    engine: RulesEngine
    full_bytes: int

    def _task(self, instance: Instance) -> TaskType:
        return self.catalog.tasks[instance["type"]]

    def _retire(self, work: State, instance: Instance, reason: str, now: int) -> None:
        if work.get("restored") and "submitted" not in kinds(instance) and "poll" not in instance["checked"]:
            add_evidence(instance, "submitted", "assumed", now)  # may have been sent after the backup: ask first
        if "submitted" not in kinds(instance):
            del work["instances"][instance["id"]]  # never left the engine
            return
        instance.update(retired=True, reason=reason, retired_at=now)
