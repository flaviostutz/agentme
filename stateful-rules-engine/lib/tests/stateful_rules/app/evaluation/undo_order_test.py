import pytest

from stateful_rules.app.evaluation.ports import Evaluation
from stateful_rules.app.facts.catalog import Catalog, FactType, Goal, TaskType
from support import Case


class Chain:
    """Reserve, then charge, then points, for as long as the order is open."""

    version, digest = 1, "a"
    depends_on = {"task.app.charge": ["task.app.reserve"], "task.app.points": ["task.app.charge", "task.app.reserve"]}  # noqa: RUF012

    def evaluate(self, facts):
        status = facts["input"]["app"]["order"]["value"]["status"]
        if status == "cancelled":
            return Evaluation([], [])
        tasks = ["task.app.reserve"]
        if "reserve" in facts["reply"].get("app", {}):
            tasks.append("task.app.charge")
        if "charge" in facts["reply"].get("app", {}):
            tasks.append("task.app.points")
        done = [{"name": "goal.app.done", "rule": "r"}] if status == "done" else []
        return Evaluation(done, [{"name": name, "item": "o1", "rule": "r"} for name in tasks])


def completed_chain(**points):
    tasks = [
        TaskType("task.app.reserve", mode="async"),
        TaskType("task.app.charge", mode="async"),
        TaskType("task.app.points", mode="async", **points),
    ]
    goal = Goal("goal.app.done", keeps=tuple(task.name for task in tasks), priority=1)
    case = Case(Chain(), catalog=Catalog([FactType("input.app.order")], tasks, [goal]))
    case.input({"status": "open"}, "input.app.order")
    for domain in ("app.reserve", "app.charge", "app.points"):
        case.outcome("reply", "applied", domain, ref=domain)
    return case


def undone(case):
    return sorted(c["type"].split(".")[2] for c in case.commands if c["op"] == "compensate")


@pytest.mark.parametrize(("allows", "first"), [(False, ["points"]), (True, ["charge", "points"])])
def test_a_removed_fact_undoes_upstream_after_the_tasks_that_hold_it(allows, first):
    case = completed_chain(allows_upstream_undo_first=allows)
    case.input({"status": "cancelled"}, "input.app.order")
    assert undone(case) == first  # reserve still waits for charge


@pytest.mark.parametrize(("allows", "after"), [(False, []), (True, ["reserve"])])
def test_an_undo_that_fails_holds_upstream_unless_the_task_allows_it_first(allows, after):
    case = completed_chain(allows_upstream_undo_first=allows)
    case.input({"status": "cancelled"}, "input.app.order")
    case.outcome("compensate", "refused", "app.points")
    before = len(case.commands)
    if allows:
        case.outcome("compensate", "applied", "app.charge")
    assert sorted(c["type"].split(".")[2] for c in case.commands[before:] if c["op"] == "compensate") == after


@pytest.mark.parametrize(("allows", "sent"), [(False, []), (True, ["charge"])])
def test_an_operator_undoes_upstream_first_only_when_the_task_allows_it(allows, sent):
    case = completed_chain(allows_upstream_undo_first=allows)
    case.input({"status": "done"}, "input.app.order")
    case.run(case.event(kind="undo", actor="ana", instance=case.instance("app.charge")))
    assert undone(case) == sent
