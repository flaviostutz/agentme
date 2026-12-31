"""Where the time of a pass goes, and what would reduce it.

usage: python probe.py split <app>          whole ruleset against one evaluation per aggregate, and against opa
       python probe.py items <app> N...     the same rules with N items per input fact
       python probe.py record <app> N...    cost of recording inputs, without any rules
       python probe.py state <app>          what fills the session state after one pass
"""

import json
import sys
import time
from pathlib import Path

from run import load

from stateful_rules.adapters.connectors.rego import engine as rego
from stateful_rules.adapters.connectors.rego.reference import OpaReference
from stateful_rules.app.evaluation.ports import Evaluation
from stateful_rules.app.evaluation.processor import Processor, new_state
from stateful_rules.app.evaluation.views import project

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
                event["value"] = {
                    "items": {f"i{n}": {**row, "score": 80 if n % 2 == 0 else 20} for n in range(items)}
                }
    return events


def facts_of(catalog, events) -> dict:
    state = new_state("s1")
    for event in events:
        state["facts"][event["name"]] = {"value": event["value"], "version": 1, "sequence": None, "source": {}}
    return project(state, catalog, {}, {})


def split(app: Path) -> None:
    info, root, catalog, _ = load(app)
    facts = facts_of(catalog, events_of(app))
    whole = rego.RegoEngine(root, processes=1, **LIMITS)
    _, load_s = clock(lambda: whole.evaluate({"input": {}}))
    result, full_s = clock(lambda: whole.evaluate(facts))
    print(json.dumps({"whole_no_facts_s": load_s, "whole_s": full_s, "outputs": len(result.emits)}), flush=True)
    times, outputs = [], 0
    for folder in sorted(p for p in root.iterdir() if (p / "rules").is_dir()):
        part = rego.RegoEngine(root, processes=1, **LIMITS)
        prefix = folder.as_posix() + "/"
        part.modules = {n: s for n, s in part.modules.items() if n.startswith((prefix, rego.LIB_DIR.as_posix()))}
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
    info, root, catalog, _ = load(app)
    for count in counts:
        events = events_of(app, count)
        facts = facts_of(catalog, events)
        engine = rego.RegoEngine(root, processes=1, timeout=300, max_mb=7000)
        try:
            result, spent = clock(lambda: engine.evaluate(facts))
            figures = {"eval_s": spent, "outputs": len(result.emits)}
        except Exception as error:  # noqa: BLE001
            figures = {"eval_error": str(error)[:150]}
        processor = Processor(catalog, rego.RegoEngine(root, processes=1))
        done, spent = clock(lambda: processor.process(new_state("s1"), events, 1))
        state = done["state"]
        figures |= {
            "pass_s": spent, "state_kb": len(json.dumps(state)) // 1024, "instances": len(state["instances"]),
            "commands": len(done["commands"]),
            "issues": {k: str(v)[:140] for k, v in state["issues"].get("issue.engine.rules", {}).items()},
            "not_stored": sum("input_not_stored" in str(v) for v in state["issues"].get("issue.engine.ingest", {}).values()),
        }  # fmt: skip
        _, spent = clock(lambda: OpaReference(str(root), engine.packages).evaluate(facts))
        print(json.dumps({"items": count, "facts": count * (len(events) - 1), "opa_binary_s": spent, **figures}), flush=True)


class Silent:
    depends_on: dict = {}

    def evaluate(self, facts):
        return Evaluation([], [])


def record(app: Path, counts: list[int]) -> None:
    info, _, catalog, _ = load(app)
    events = events_of(app)
    for count in counts:
        _, spent = clock(lambda: Processor(catalog, Silent()).process(new_state("s1"), events[:count], 1))
        print(json.dumps({"inputs_in_one_pass": min(count, len(events)), "record_and_reconcile_s": spent}), flush=True)


def state(app: Path) -> None:
    info, root, catalog, _ = load(app)
    found = Processor(catalog, rego.RegoEngine(root, **LIMITS)).process(new_state("s1"), events_of(app), 1)["state"]
    size = {key: len(json.dumps(value)) for key, value in found.items()}
    total, instances = sum(size.values()), found["instances"].values()
    depends = json.loads((root / "manifest.json").read_text())["depends_on"]
    print(json.dumps({
        "state_kb": total // 1024,
        "share_percent": {k: v * 100 // total for k, v in size.items() if v > total // 50},
        "instances": len(instances),
        "instance_bytes": size["instances"] // max(1, len(instances)),
        "max_needs_bytes": max((len(json.dumps(v)) for v in depends.values()), default=0),
    }))  # fmt: skip


if __name__ == "__main__":
    mode, folder = sys.argv[1], Path(sys.argv[2]).resolve()
    numbers = [int(n) for n in sys.argv[3:]]
    {"split": split, "items": items, "record": record, "state": state}[mode](folder, *([numbers] if numbers else []))
