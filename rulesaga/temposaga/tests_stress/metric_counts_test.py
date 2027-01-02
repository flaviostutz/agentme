"""Metrics under stress: random liars and faults, where the counts must still match what the session holds."""

import logging
from typing import Any

import pytest

from scenarios import DAY, liar
from world import World

KINDS = ("input", "reply", "task", "lifecycle", "issue", "derived", "goal", "alarm", "timer")


def recording(world: World) -> list[list[Any]]:
    """Collect the records of every pass of a world."""
    records: list[list[Any]] = []
    process = world.processor.process

    def measured(*args: Any, **options: Any) -> dict[str, Any]:
        result = process(*args, **options)
        records.extend(result["metrics"])
        return result

    world.processor.process = measured
    return records


def total(records: list[list[Any]], metric: str, **labels: str) -> int:
    return sum(r[1] for r in records if r[0] == metric and labels.items() <= r[2].items())


@pytest.mark.parametrize("seed", range(200))
def test_counts_match_the_session_however_parties_behave(seed, caplog):
    world, rand = liar(seed)
    records = recording(world)
    seen: set[str] = set()
    process = world.processor.process

    def remembered(*args: Any, **options: Any) -> dict[str, Any]:
        result = process(*args, **options)
        seen.update(result["state"]["instances"])  # a task that was never sent leaves the state again
        return result

    world.processor.process = remembered
    if rand.random() < 0.5:  # a goal, a reopen and another goal
        world.operator(20 * DAY, "reopen").order(21 * DAY, "cancelled")
    with caplog.at_level(logging.WARNING):
        world.run(30 * DAY)

    assert "no metrics for" not in caplog.text
    instances = world.state["instances"].values()
    assert total(records, "workflow_start_total") == 1
    assert total(records, "workflow_goal_total") == (1 if world.state.get("goal_counted") else 0)
    assert total(records, "task_total", outcome="created") == len(seen)
    assert total(records, "task_total", outcome="cancelled") >= len(seen) - len(instances)
    done = [i for i in instances if any(e["kind"] == "completed" for e in i["evidence"])]
    assert total(records, "task_total", outcome="done") == len(done)
    assert len([r for r in records if r[0] == "task_duration"]) == len(done)
    for kind in KINDS:
        active = [r[1] for r in records if r[0] == "rule_facts_active_size" and r[2]["type"] == kind]
        change = {
            op: [r[1] for r in records if r[0] == "rule_facts_changes_size" and r[2] == {"type": kind, "op": op}]
            for op in ("inserted", "removed")
        }
        before = [0, *active[:-1]]
        expected = [a + i - r for a, i, r in zip(before, change["inserted"], change["removed"], strict=True)]
        assert active == expected, kind
    assert all(r[1] >= 0 for r in records)
    # a pass evaluates at most a few hundred tasks here: seconds would be a defect
    assert max(r[1] for r in records if r[0] == "rule_eval_duration") < 5000
