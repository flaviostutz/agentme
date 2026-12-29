"""Dry run of a ruleset over the stored state of a session. Nothing is sent or changed."""

from collections import Counter
from typing import Any

from stateful_rules.app.evaluation.processor import Processor
from stateful_rules.app.evaluation.views import Instance, State
from stateful_rules.app.saga.step import Step, step_of

_PROBLEMS = ("evaluation_failed", "migration_failed", "rules_mismatch")
_LEAVES = {
    Step.COMPENSATE: "undo",
    Step.STATUS_UNDO: "undo",
    Step.WAIT_APPROVAL: "undo after approval",
    Step.CANCEL: "cancel",
    Step.STATUS: "cancel",
    Step.KEEP: "keep, needs an operator",
    Step.ESCALATE: "cannot undo, needs an operator",
    Step.SETTLED: "drop",
}


def preview(processor: Processor, state: State, now: int) -> dict[str, Any]:
    """What the first pass under these rules would do to one session.

    `actions` maps `<what> <task type>` to a count, for tasks that would leave or be requested.
    """
    after = processor.process(state, [], now)["state"]

    def leaving(instance: Instance) -> str:
        return _LEAVES.get(step_of(instance, processor.catalog.tasks[instance["type"]]), "drop")

    before = state["instances"]
    actions = Counter(
        f"{leaving(i)} {i['type']}"
        for key, i in after["instances"].items()
        if i["retired"] and not _retired(before, key)
    )
    actions.update(f"drop {i['type']}" for key, i in before.items() if key not in after["instances"])
    actions.update(f"request {i['type']}" for key, i in after["instances"].items() if key not in before)
    issues, known = after["issues"].get("issue.engine", {}), state["issues"].get("issue.engine", {})
    return {
        "actions": dict(sorted(actions.items())),
        "goal": after["goal"] if after["goal"] != state["goal"] else None,
        "problems": [name for name in _PROBLEMS if issues.get(name) and issues.get(name) != known.get(name)],
    }


def _retired(instances: dict[str, Instance], key: str) -> bool:
    return key in instances and instances[key]["retired"]


def totals(previews: list[dict[str, Any]]) -> dict[str, Any]:
    """Add up the previews of many sessions."""
    actions: Counter[str] = Counter()
    for item in previews:
        actions.update(item["actions"])
    return {
        "sessions": len(previews),
        "sessions_changed": sum(1 for p in previews if p["actions"] or p["goal"] or p["problems"]),
        "actions": dict(sorted(actions.items())),
        "goals": dict(sorted(Counter(p["goal"] for p in previews if p["goal"]).items())),
        "problems": dict(sorted(Counter(name for p in previews for name in p["problems"]).items())),
    }
