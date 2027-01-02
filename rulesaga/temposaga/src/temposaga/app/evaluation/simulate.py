"""Run a scenario through the processor without a workflow runtime."""

from typing import Any

from regosaga import ENGINE_ISSUES
from temposaga.app.evaluation.monitor import facts_of, stuck
from temposaga.app.evaluation.processor import Processor, new_state
from temposaga.app.facts.metrics import series_label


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
    session_id: str = "sim",
) -> dict[str, Any]:
    """Apply events one at a time.

    Events are those of the processor, plus optional `at` (seconds) and, instead of `instance`,
    `task` and `item` to point at the latest instance. `{"at": n}` alone only advances time.
    Returns the commands of each step, the final facts, the stuck reasons and what the metrics of rules counted.
    """
    state, now, steps = new_state(session_id), 0, []
    counted: dict[str, int] = {}
    for number, given in enumerate(events, 1):
        event = dict(given)
        now = event.pop("at", now + 1)
        if "task" in event:
            event["instance"] = _instance(state, event.pop("task"), str(event.pop("item")))
        batch = [{"id": f"e{number}", **event}] if event else []
        result = processor.process(state, batch, now)
        state = result["state"]
        for name, value, labels, *described in result["metrics"]:
            if described:  # a metric of a rule
                series = series_label(name, labels)
                counted[series] = counted.get(series, 0) + value
        commands = [f"{c['op']} {c['instance']}" for c in result["commands"]]
        steps.append({"event": given, "commands": commands, "goal": state["goal"]})
        if failed := state["issues"].get(ENGINE_ISSUES, {}).get("rule_eval_failed"):
            steps[-1]["failed"] = failed[0]["detail"]
    return {
        "steps": steps,
        "facts": facts_of(state, processor.catalog),
        "completed": state["completed"],
        "rule_tags": state.get("rule_tags", []),
        "rule_metrics": counted,
        "stuck": stuck(state, processor.catalog, now),
    }
