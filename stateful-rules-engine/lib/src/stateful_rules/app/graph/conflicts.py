"""Two rules must never give one fact, goal, timer or task different values at the same time."""

from itertools import combinations
from math import inf

from stateful_rules.app.graph.model import Condition, Rule

_ORDERED = ("eq", "gt", "gte", "lt", "lte")


def _range(condition: Condition) -> tuple[float, bool, float, bool] | None:
    """(low, low excluded, high, high excluded) of a numeric comparison."""
    if condition.op not in _ORDERED or condition.value is None or condition.value[0] != "number":
        return None
    number = float(str(condition.value[1]))
    low = (number, condition.op == "gt") if condition.op in ("eq", "gt", "gte") else (-inf, False)
    high = (number, condition.op == "lt") if condition.op in ("eq", "lt", "lte") else (inf, False)
    return (*low, *high)


def _same_path(one: Condition, other: Condition) -> bool:
    """Whether two conditions on the same attribute cannot both hold."""
    ops = {one.op, other.op}
    if ops == {"eq", "neq"}:
        return one.value == other.value
    if ops == {"eq"}:
        return one.value != other.value
    first, second = _range(one), _range(other)
    if first is None or second is None:
        return False
    low, low_open = max(first[:2], second[:2])
    high, high_open = min(first[2:], second[2:], key=lambda bound: (bound[0], not bound[1]))
    return low > high or (low == high and (low_open or high_open))


def _clash(one: Condition, other: Condition) -> bool:
    if one.op == "absent":
        return other.op != "absent" and other.path[: len(one.path)] == one.path
    # engine rule: a reply exists exactly when its task is done
    waiting = one.op == "eq" and one.value == ("string", "pending") and one.path[0] == "task"
    if waiting and one.path[2:] == ("value", "items", None, "status"):
        return other.op != "absent" and other.path[:2] == ("reply", one.path[1])
    return one.path == other.path and _same_path(one, other)


def exclusive(one: Rule, other: Rule) -> bool:
    """Whether the bodies of two rules can be shown to never hold together."""
    return any(_clash(a, b) or _clash(b, a) for a in one.requires for b in other.requires)


def _same_value(one: Rule, other: Rule) -> bool:
    """Both give the same thing, for an output of one item or of no item at all."""
    if one.gives is None or one.gives != other.gives:
        return False
    return "item" in one.keys or "null" not in one.gives  # any of many items is not one value


def check_conflicts(rules: list[Rule]) -> list[str]:
    """Every pair of rules that may give one thing two values."""
    outputs = [rule for rule in rules if rule.writes and rule.kind != "helper"]
    return [
        f"{one.rule_id} and {other.rule_id} may give {one.writes} different values at once; "
        "give the same value, or make their conditions exclude each other in the rule bodies"
        for one, other in combinations(outputs, 2)
        if one.writes == other.writes and not _same_value(one, other) and not exclusive(one, other)
    ]
