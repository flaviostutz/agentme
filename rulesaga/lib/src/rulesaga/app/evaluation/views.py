"""Projections of session state into facts. The instance ledger is the only source for them."""

from typing import Any

from rulesaga.app.facts.catalog import Catalog
from rulesaga.app.facts.naming import FACT_TYPES, split_name
from rulesaga.app.saga.step import FAILED, HAPPENED, Step, doubt, kinds, last_of, step_of

State = dict[str, Any]
Instance = dict[str, Any]
RECENT = 12  # evidence entries shown in an issue
_CONCLUSIVE = (*HAPPENED, *FAILED, "pending", "undo_completed", "undo_pending", "undo_refused", "undo_partial")


def is_open(instance: Instance, catalog: Catalog) -> bool:
    """Tell whether a retired instance still needs cleanup."""
    step = step_of(instance, catalog.tasks[instance["type"]])
    if step is Step.KEEP:
        return bool(instance.get("resolved") is not True)
    return step is not Step.SETTLED


def _problems(instance: Instance, catalog: Catalog) -> list[dict[str, Any]]:
    seen = kinds(instance)
    step = step_of(instance, catalog.tasks[instance["type"]])
    # a retired part is simply compensated
    found = [a for a in instance["anomalies"] if not (instance["retired"] and a["kind"] == "partial_effect")]
    if not instance["retired"] and seen & FAILED and not seen & HAPPENED:
        found.append({"kind": "failed"})
    if step is Step.SUBMIT and instance.get("looping"):
        found.append({"kind": "keeps_coming_back"})
    if step is Step.ESCALATE:
        found.append({"kind": "compensation_failed"})
    if step is Step.KEEP and instance.get("resolved") is not True:
        found.append({"kind": "committed_effect_kept"})
    if step is not Step.SETTLED and (cause := _raised(instance)):
        found.append({"kind": "call_failed", "detail": cause})
    latest = instance["evidence"][-1]["kind"] if instance["evidence"] else None
    if latest == "not_sent" and step not in (Step.SETTLED, Step.NOTHING, Step.KEEP):
        found.append({"kind": "not_sent"})
    if latest in ("unknown", "cancel_unknown") and step not in (Step.SETTLED, Step.NOTHING, Step.KEEP):
        found.append({"kind": "outcome_unknown"})
    reason = doubt(instance, catalog.tasks[instance["type"]])
    if reason and step in (Step.POLL, Step.POLL_UNDO, Step.WAIT_APPROVAL):
        found.append({"kind": reason})
    return found


def _raised(instance: Instance) -> str | None:
    """The exception of a call that no later answer of the party has made obsolete."""
    for entry in reversed(instance["evidence"]):
        if entry.get("raised"):
            return entry.get("detail", "the call raised an exception")
        if entry["kind"] in _CONCLUSIVE:
            break
    return None


def issues_of(state: State, catalog: Catalog) -> dict[str, dict[str, Any]]:
    """All issue items, keyed by issue fact name then `task.<aggregate>.<name>:<instance>`."""
    issues: dict[str, dict[str, Any]] = {
        name: {key: {"events": list(events)} for key, events in items.items()}
        for name, items in state["issues"].items()
        if items
    }
    for instance in state["instances"].values():
        problems = _problems(instance, catalog)
        if problems:
            domain = split_name(instance["type"])[1]
            key = f"{instance['type']}:{instance['id']}"
            # what a person needs to find the case at the party: our key, its reference and what was said
            known = {
                "key": instance["id"],
                "external_id": instance.get("external_id"),
                "attempts": instance["attempts"],
            }
            item = {"events": problems, **known, "evidence": instance["evidence"][-RECENT:]}
            issues.setdefault(f"issue.{domain}", {})[key] = item
    return issues


def _invocation_state(instance: Instance) -> str:
    # an answer wins over progress reports whatever order they arrived in
    seen = kinds(instance)
    answer = next((kind for kind in ("completed", "partial", "refused", "no_effect") if kind in seen), None)
    return answer or last_of(instance, ("submitted", "pending", "unknown", "not_sent")) or "not_sent"


def _task_view(instance: Instance) -> dict[str, Any]:
    return {
        "id": instance["id"],
        "status": "done" if "completed" in kinds(instance) else "pending",
        "params": instance["params"],
        "rule": instance["rule"],
        "invocation": {
            "state": _invocation_state(instance),
            "external_id": instance.get("external_id"),
            "attempts": instance["attempts"],
        },
    }


def _put(facts: dict[str, Any], name: str, key: str, value: Any) -> None:
    fact_type, domain = split_name(name)
    aggregate, short = domain.split(".")
    entry = facts[fact_type].setdefault(aggregate, {}).setdefault(short, {"value": {"items": {}}})
    entry["value"]["items"][key] = value


def _set(facts: dict[str, Any], name: str, envelope: Any) -> None:
    fact_type, domain = split_name(name)
    aggregate, short = domain.split(".")
    facts[fact_type].setdefault(aggregate, {})[short] = envelope


def _put_instance(facts: dict[str, Any], instance: Instance, catalog: Catalog) -> None:
    domain = split_name(instance["type"])[1]
    if not instance["retired"]:
        _put(facts, instance["type"], instance["item"], _task_view(instance))
        if "completed" in kinds(instance):
            _put(facts, f"reply.{domain}", instance["item"], instance.get("reply") or {})
    elif is_open(instance, catalog):
        entry = {
            "status": "pending",
            "reason": instance["reason"],
            "step": str(step_of(instance, catalog.tasks[instance["type"]])),
            "old_task": _task_view(instance),
            "old_reply": instance.get("reply"),
        }
        _put(facts, f"lifecycle.{domain}", f"{instance['type']}:{instance['id']}", entry)


def project(state: State, catalog: Catalog, outputs: dict[str, Any], timers: dict[str, Any]) -> dict[str, Any]:
    """Build `input.facts`: facts[type][aggregate][name].value, items under value.items."""
    facts: dict[str, Any] = {fact_type: {} for fact_type in FACT_TYPES}
    for name, envelope in state["facts"].items():
        _set(facts, name, envelope)
    for instance in state["instances"].values():
        _put_instance(facts, instance, catalog)
    for name, items in issues_of(state, catalog).items():
        for key, value in items.items():
            _put(facts, name, key, value)
    # rules stop at the goal: say that these facts are as they were then, not the current situation
    frozen = {"as_of": state["goal"]} if state["sealed"] else {}
    for name, output in outputs.items():
        source = {"rules": output["rules"]}
        if split_name(name)[0] != "goal":
            source |= frozen
        _set(facts, name, {"value": output["value"], "source": source})
    for name, items in timers.items():
        for item, timer in items.items():
            known = {k: v for k, v in timer.items() if v is not None}
            _put(facts, name, item, {**known, "source": frozen} if frozen else known)
    return facts
