"""Where the time of an evaluation goes, and what would reduce it.

usage: python probe.py split <app>          whole ruleset against one evaluation per aggregate, and against opa
       python probe.py items <app> N...     the same rules with N items per input fact
"""

import json
import os
import sys
import time
from pathlib import Path

from run import facts_of, load

from regosaga.adapters.connectors.rego import engine as rego
from regosaga.adapters.connectors.rego.reference import OpaReference

LIMITS = {"timeout": 900, "max_mb": 7000}


def clock(function):
    start = time.perf_counter()
    value = function()
    return value, round(time.perf_counter() - start, 2)


def events_of(app: Path, items: int | None = None) -> list[dict]:
    events = [{"id": f"e{n}", **e} for n, e in enumerate(json.loads((app / "events.json").read_text()))]
    if items:
        for event in events:
            if "items" in event["value"]:
                row = {"score": 80, "amount_minor": 10}
                event["value"] = {"items": {f"i{n}": {**row, "score": 80 if n % 2 == 0 else 20} for n in range(items)}}
    return events


def split(app: Path) -> None:
    info, root, catalog = load(app)
    facts = facts_of(events_of(app))
    whole = rego.RegoEngine(root, processes=1, verify=False, engine=os.environ.get("ENGINE", "regorus"), **LIMITS)
    _, load_s = clock(lambda: whole.evaluate({}))
    result, full_s = clock(lambda: whole.evaluate(facts))
    print(json.dumps({"whole_no_facts_s": load_s, "whole_s": full_s, "outputs": len(result.emits)}), flush=True)
    times, outputs = [], 0
    for folder in sorted(p for p in root.iterdir() if (p / "rules").is_dir()):
        part = rego.RegoEngine(root, processes=1, verify=False, engine=os.environ.get("ENGINE", "regorus"), **LIMITS)
        prefix = folder.as_posix() + "/"
        part.modules = {n: s for n, s in part.modules.items() if n.startswith(prefix)}
        part.packages = [p for p in part.packages if p.split(".")[1] == folder.name]
        found, spent = clock(lambda: part.evaluate(facts))
        times.append(spent)
        outputs += len(found.emits)
    print(json.dumps({"parts": len(times), "sum_of_parts_s": round(sum(times), 2), "slowest_part_s": max(times),
                      "outputs": outputs}), flush=True)  # fmt: skip
    reference = OpaReference(str(root), whole.packages)
    try:
        found, spent = clock(lambda: reference.evaluate(facts))
        print(json.dumps({"opa_binary_s": spent, "outputs": len(found.emits)}))
    except Exception as error:  # noqa: BLE001
        print(json.dumps({"opa_error": str(error)[:200]}))


def items(app: Path, counts: list[int]) -> None:
    info, root, catalog = load(app)
    for count in counts:
        events = events_of(app, count)
        facts = facts_of(events)
        engine = rego.RegoEngine(
            root, processes=1, timeout=300, max_mb=7000, verify=False, engine=os.environ.get("ENGINE", "regorus")
        )
        try:
            result, spent = clock(lambda: engine.evaluate(facts))
            figures = {"eval_s": spent, "outputs": len(result.emits)}
        except Exception as error:  # noqa: BLE001
            figures = {"eval_error": str(error)[:150]}
        _, spent = clock(lambda: OpaReference(str(root), engine.packages).evaluate(facts))
        print(
            json.dumps({"items": count, "facts": count * (len(events) - 1), "opa_binary_s": spent, **figures}),
            flush=True,
        )


if __name__ == "__main__":
    mode, folder = sys.argv[1], Path(sys.argv[2]).resolve()
    numbers = [int(n) for n in sys.argv[3:]]
    {"split": split, "items": items}[mode](folder, *([numbers] if numbers else []))
