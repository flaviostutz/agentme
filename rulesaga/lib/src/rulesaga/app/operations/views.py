"""What a session waits for, what an operator may do with it, and what many sessions add up to."""

from collections import Counter
from collections.abc import Callable
from typing import Any

from rulesaga.app.evaluation.control import undo_problem
from rulesaga.app.evaluation.views import State, is_open, issues_of
from rulesaga.app.facts.catalog import Catalog
from rulesaga.app.facts.naming import ENGINE_ISSUES
from rulesaga.app.operations.labels import missing_inputs
from rulesaga.app.saga.step import Step, doubt, kinds, partial_wanted, step_of

_TEXT = {
    Step.SUBMIT: "the task is to be submitted",
    Step.POLL: "the outcome is being asked for",
    Step.CANCEL: "a cancellation is to be sent",
    Step.COMPENSATE: "an undo is to be sent",
    Step.POLL_UNDO: "the outcome of the undo is being asked for",
    Step.WAIT_APPROVAL: "waits for approval",
    Step.ESCALATE: "cannot be undone: needs a person",
    Step.KEEP: "a committed effect is kept: needs a person",
}
_DUE = (Step.SUBMIT, Step.POLL, Step.POLL_UNDO)


def readable(missing: dict[str, str], name: str, view: Callable[[], Any]) -> Any:
    """One part of what is shown of a session; None, with the reason in `missing`, when it cannot be read.

    A session of another build may hold what this catalog no longer declares.
    """
    try:
        return view()
    except KeyError as error:
        missing[name] = f"this catalog does not declare {error}: ask a tool of the session's build"
        return None


def waiting(state: State, catalog: Catalog, inputs: tuple[str, ...] = ()) -> list[dict[str, Any]]:
    """Why the session has not finished."""
    found = []
    for instance in state["instances"].values():
        step = step_of(instance, catalog.tasks[instance["type"]])
        if instance["retired"] and not is_open(instance, catalog):
            continue
        if not instance["retired"] and step is Step.NOTHING:
            continue
        why = _TEXT.get(step, str(step))
        if stop := state.get("blocked", {}).get(instance["id"]):
            why = f"held by the stop of {stop['type']} {stop['op']}"
        found.append({"instance": instance["id"], "task": instance["type"], "why": why})
    found += [
        {"timer": name, "item": item, "due_at": timer["started_at"] + timer["seconds"]}
        for name, items in state["timers"].items()
        for item, timer in items.items()
        if timer.get("fired_at") is None and not state["sealed"]
    ]
    found += [{"input": name} for name in missing_inputs(state, inputs)]
    if paused := state.get("paused"):
        found.insert(0, {"paused_by": paused["actor"], "at": paused["at"]})
    return found


def _retry(state: State, catalog: Catalog) -> str:
    """Why a retry would do nothing; empty when something is scheduled."""
    issues = state["issues"].get(ENGINE_ISSUES, {})
    if state["eval_failed"] or "pass_failed" in issues:
        return ""
    steps = {step_of(i, catalog.tasks[i["type"]]) for i in state["instances"].values()}
    allowed = (Step.POLL, Step.POLL_UNDO) if state.get("paused") else _DUE
    if steps & set(allowed):
        return ""
    return "the session is paused" if state.get("paused") else "nothing is scheduled"


def _approvable(state: State, catalog: Catalog) -> list[str]:
    found = []
    for instance in state["instances"].values():
        task = catalog.tasks[instance["type"]]
        step = step_of(instance, task)
        again = step in (Step.POLL, Step.POLL_UNDO) and doubt(instance, task)
        looping = step is Step.SUBMIT and instance.get("looping")
        if step is Step.WAIT_APPROVAL or again or looping or partial_wanted(instance):
            found.append(instance["id"])
    return found


def actions(state: State, catalog: Catalog) -> list[dict[str, Any]]:
    """Every operator action with whether it makes sense now, and why not."""

    def entry(action: str, problem: str, **more: Any) -> dict[str, Any]:
        return {"action": action, "allowed": not problem, "why": problem, **more}

    approve = _approvable(state, catalog)
    settle = [i["id"] for i in state["instances"].values() if i["retired"] and is_open(i, catalog)]
    settle += [i["id"] for i in state["instances"].values() if state["sealed"] and "completed" not in kinds(i)]
    issues = sorted({key.split(":", 1)[-1] for items in issues_of(state, catalog).values() for key in items})
    paused = bool(state.get("paused"))
    undo = [i["id"] for i in state["instances"].values() if not undo_problem(state, i, catalog)]
    return [
        entry("pause", "the session is paused" if paused else ""),
        entry("resume", "" if paused else "the session is not paused"),
        entry("retry", _retry(state, catalog)),
        entry("approve", "" if approve else "nothing waits for approval", instances=approve),
        entry("settle", "" if settle else "nothing to settle", instances=sorted(set(settle))),
        entry("resolve", "" if issues else "there is no issue", instances=issues),
        entry("reopen", "" if state["sealed"] else "no goal was reached"),
        entry("undo", "" if undo else "no effect of a finished case can be undone", instances=undo),
        entry("claim", ""),
        entry("release", "" if state.get("claim") else "nobody claimed it"),
        entry("note", ""),
        entry("tag", ""),
        entry("untag", "" if state.get("tags") else "no tag was given"),
    ]


def sum_params(states: list[State]) -> dict[str, dict[str, Any]]:
    """What the given sessions asked for: tasks, those done, and each whole number parameter summed."""
    found: dict[str, dict[str, Any]] = {}
    for state in states:
        for instance in state["instances"].values():
            entry = found.setdefault(instance["type"], {"tasks": 0, "completed": 0, "params": Counter()})
            entry["tasks"] += 1
            entry["completed"] += "completed" in kinds(instance)
            entry["params"].update(
                {k: v for k, v in instance["params"].items() if isinstance(v, int) and not isinstance(v, bool)}
            )
    return {name: {**entry, "params": dict(entry["params"])} for name, entry in sorted(found.items())}
