"""Are the rules processed correctly at scale? No timing here: only whether every output is the right one.

usage: python verify.py ladders
       python verify.py systems <folder of generated applications>
The engine is `ENGINE` (default regorus). Ladders are compared with results worked out here in plain Python, so a rule
that was not processed, or processed wrongly, is seen. Generated systems are compared with `opa`, round by round.
Both also change some facts and evaluate again: exactly the facts that should change must be reported.
"""

import copy
import importlib
import json
import os
import sys
import tempfile
from pathlib import Path

from ladder import FEW, LIMITS, PACKAGE, case

from regosaga import Catalog, Evaluation, FactType, OpaReference, RegoEngine, Ruleset, evaluate, put_fact

ENGINE = os.environ.get("ENGINE", "regorus")
SIZES = {"items": 30_000, "rules": 3_200, "join": 1_000, "group": 2_000, "data": 100_000, "payload": 4_000_000}
SHOWN = 5


def expected(ladder: str, size: int, facts: dict, data: dict) -> dict:
    """Every derived fact of a ladder case, worked out without a rules engine."""
    rows = facts["app"]["rows"]["items"]
    if ladder in ("items", "rules"):
        count = 20 if ladder == "items" else size
        return {f"d{n}": sum(r["qty"] for r in rows.values() if r["qty"] > n % 10) for n in range(count)}
    if ladder == "join":
        groups = {r["group"] for r in facts["app"]["stock"]["items"].values()}
        return {"matched": {i: True for i, r in rows.items() if r["group"] in groups}}
    if ladder == "group":
        groups = [r["group"] for r in rows.values()]
        counted = {g: 0 for g in groups}
        for g in groups:
            counted[g] += 1
        return {"peers": {i: counted[r["group"]] for i, r in rows.items()}}
    if ladder == "data":
        prices = data["app"]["prices"]["by_key"]
        return {"price": {i: prices[r["key"]] for i, r in rows.items() if r["key"] in prices}}
    return {"length": {i: len(r["text"]) for i, r in rows.items()}}


def changed(ladder: str, facts: dict) -> dict:
    """The same facts with one item removed and one changed."""
    other = copy.deepcopy(facts)
    items = other["app"]["rows"]["items"]
    first, second = list(items)[:2]
    del items[first]
    items[second] = {**items[second], "qty": 9, "group": -1, "key": "k0", "text": items[second]["text"] + "y"}
    return other


def leaves(derived: dict) -> dict[str, object]:
    """`derived.app.<name>[item]` -> value."""
    found = {}
    for name, value in derived.items():
        if isinstance(value, dict):
            found.update({f"derived.app.{name}[{item}]": v for item, v in value.items()})
        else:
            found[f"derived.app.{name}"] = value
    return found


def facts_by_name(derived: dict) -> dict:
    return {f"derived.app.{name}": value for name, value in derived.items() if value != {}}


def compared(want: dict, got: dict) -> list[str]:
    problems = []
    for label, names in (
        ("not processed", sorted(set(want) - set(got))),
        ("should not be there", sorted(set(got) - set(want))),
        ("wrong value", sorted(n for n in set(want) & set(got) if want[n] != got[n])),
    ):
        if names:
            problems.append(f"{len(names)} {label}, such as {names[:SHOWN]}")
    return problems


def verify_ladder(ladder: str, size: int) -> list[str]:
    rules, facts, data = case(ladder, size)
    names = {rule.split('"')[3] for rule in rules}
    kinds = [FactType("input.app.rows"), FactType("input.app.stock")]
    models = {"app": importlib.import_module("ladder").AppData} if data else None
    catalog = Catalog([*kinds, *(FactType(name) for name in sorted(names))], [], [], models)
    with tempfile.TemporaryDirectory() as folder:
        for start in range(0, len(rules), PACKAGE):
            head = f"package rules.load{start}\n\nimport rego.v1\n"
            Path(folder, f"load{start}.rego").write_text("\n".join([head, *rules[start : start + PACKAGE]]))
        ruleset = Ruleset(folder, catalog, data=data or None, processes=1, engine=ENGINE, **LIMITS)
        first = ruleset.eval(facts, 1)
        before = leaves(expected(ladder, size, facts, data))
        problems = compared(before, leaves(first.facts.get("derived", {}).get("app", {})))
        # evaluate the changed facts on top of the earlier result, as a session does
        given = {**first.facts, "app": changed(ladder, facts)["app"]}
        second = ruleset.eval(given, 1)
        after = leaves(expected(ladder, size, given, data))
        problems += [
            f"after a change: {p}" for p in compared(after, leaves(second.facts.get("derived", {}).get("app", {})))
        ]
        # the changes are reported by fact, whatever number of its items changed
        old, new = (
            facts_by_name(expected(ladder, size, facts, data)),
            facts_by_name(expected(ladder, size, given, data)),
        )
        reported = {
            "added": (sorted(second.added), sorted(set(new) - set(old))),
            "removed": (sorted(second.removed), sorted(set(old) - set(new))),
            "updated": (sorted(second.updated), sorted(n for n in set(new) & set(old) if new[n] != old[n])),
        }
        problems += [
            f"after a change: {kind}: {len(got)} reported, {len(want)} right"
            for kind, (got, want) in reported.items()
            if got != want
        ]
    return problems


class Compared:
    """The engine under test, every call of which is also answered by `opa`."""

    def __init__(self, engine: RegoEngine, reference: OpaReference) -> None:
        self.engine, self.reference = engine, reference
        self.depends_on = engine.depends_on
        self.given = engine.given
        self.problems: list[str] = []
        self.outputs = 0

    def evaluate(self, facts: dict) -> Evaluation:
        got, want = self.engine.evaluate(facts), self.reference.evaluate(facts)
        sets = [{json.dumps(o, sort_keys=True) for o in [*e.emits, *e.tasks]} for e in (want, got)]
        self.outputs += len(sets[0])
        for label, found in (("not processed", sets[0] - sets[1]), ("should not be there", sets[1] - sets[0])):
            if found:
                self.problems.append(f"{len(found)} outputs {label}, such as {sorted(found)[:2]}")
        return got


def verify_system(app: Path) -> tuple[int, list[str]]:
    sys.path.insert(0, str(app))
    info = json.loads((app / "info.json").read_text())
    root = app / info["package"]
    catalog = importlib.import_module(f"{info['package']}.models").MODELS
    engine = RegoEngine(root, processes=1, verify=False, engine=ENGINE, **LIMITS)
    compared_engine = Compared(engine, OpaReference(root, engine.packages))
    events = json.loads((app / "events.json").read_text())
    for kept in (events, [e for n, e in enumerate(events) if n % 7]):  # all inputs, then with some gone
        facts: dict = {}
        for event in kept:
            put_fact(facts, event["name"], event["value"])
        evaluate(compared_engine, catalog, facts, 1)
    return compared_engine.outputs, compared_engine.problems


def main(argv: list[str]) -> int:
    failed = 0
    if argv[0] == "ladders":
        for ladder, size in SIZES.items():
            problems = verify_ladder(ladder, size)
            failed += bool(problems)
            print(json.dumps({"ladder": ladder, "size": size, "engine": ENGINE, "problems": problems}), flush=True)
    else:
        for app in sorted(Path(argv[1]).resolve().iterdir()):
            outputs, problems = verify_system(app)
            failed += bool(problems) or not outputs
            print(
                json.dumps({"app": app.name, "engine": ENGINE, "outputs_compared": outputs, "problems": problems[:6]}),
                flush=True,
            )
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
