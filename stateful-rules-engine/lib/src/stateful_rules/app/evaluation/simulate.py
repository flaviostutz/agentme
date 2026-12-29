"""Run a scenario through the processor without a workflow runtime."""

from collections.abc import Callable
from typing import Any

from stateful_rules.app.evaluation.monitor import facts_of, stuck
from stateful_rules.app.evaluation.ports import RulesEngine
from stateful_rules.app.evaluation.processor import Processor, new_state


def _instance(state: dict[str, Any], task: str, item: str) -> str:
    found = [i for i in state["instances"].values() if i["type"] == task and i["item"] == item]
    if not found:
        msg = f"no instance of {task} for item {item}"
        raise ValueError(msg)
    return max(found, key=lambda i: i["gen"])["id"]


def simulate(
    processor: Processor,
    events: list[dict[str, Any]],
    *,
    load_rules: Callable[[str], RulesEngine] | None = None,
    session_id: str = "sim",
) -> dict[str, Any]:
    """Apply events one at a time.

    Events are those of the processor, plus optional `at` (seconds) and, instead of `instance`,
    `task` and `item` to point at the latest instance. `{"at": n}` alone only advances time.
    `{"rules": folder}` alone deploys another ruleset, which needs a higher version.
    Returns the commands of each step, the final facts and the stuck reasons.
    """
    state, now, steps = new_state(session_id), 0, []
    for number, given in enumerate(events, 1):
        event = dict(given)
        now = event.pop("at", now + 1)
        rules = event.pop("rules", None)
        if rules is not None and load_rules is not None:
            processor.engine = load_rules(rules)
        if "task" in event:
            event["instance"] = _instance(state, event.pop("task"), str(event.pop("item")))
        batch = [{"id": f"e{number}", **event}] if event else []
        result = processor.process(state, batch, now)
        state = result["state"]
        commands = [f"{c['op']} {c['instance']}" for c in result["commands"]]
        steps.append({"event": given, "commands": commands, "goal": state["goal"]})
        if failed := state["issues"].get("issue.engine", {}).get("evaluation_failed"):
            steps[-1]["failed"] = failed[0]["detail"]
    return {
        "steps": steps,
        "facts": facts_of(state, processor.catalog),
        "completed": state["completed"],
        "stuck": stuck(state, processor.catalog, now),
    }
