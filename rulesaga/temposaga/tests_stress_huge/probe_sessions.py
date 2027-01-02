"""Where the time of a session pass goes.

usage: python probe_sessions.py items <app> N...     one pass with N items per input fact
       python probe_sessions.py record <app> N...    cost of recording inputs, without any rules
       python probe_sessions.py state <app>          what fills the session state after one pass
"""

import json
import os
import sys
from pathlib import Path

from probe import LIMITS, clock, events_of
from run import load

from regosaga.app.evaluation.ports import Evaluation
from temposaga.adapters.connectors.rules import RegoEngine as SessionEngine
from temposaga.app.evaluation.processor import Processor, new_state


def items(app: Path, counts: list[int]) -> None:
    info, root, catalog = load(app)
    for count in counts:
        events = events_of(app, count)
        processor = Processor(catalog, SessionEngine(root, processes=1, engine=os.environ.get("ENGINE", "regorus")))
        done, spent = clock(lambda: processor.process(new_state("s1"), events, 1))
        state = done["state"]
        figures = {
            "items": count, "pass_s": spent, "state_kb": len(json.dumps(state)) // 1024,
            "instances": len(state["instances"]), "commands": len(done["commands"]),
            "issues": {k: str(v)[:140] for k, v in state["issues"].get("issue.engine.rules", {}).items()},
            "not_stored": sum("input_not_stored" in str(v) for v in state["issues"].get("issue.engine.ingest", {}).values()),
        }  # fmt: skip
        print(json.dumps(figures), flush=True)


class Silent:
    depends_on: dict = {}

    def evaluate(self, facts):
        return Evaluation([], [])


def record(app: Path, counts: list[int]) -> None:
    info, _, catalog = load(app)
    events = events_of(app)
    for count in counts:
        _, spent = clock(lambda: Processor(catalog, Silent()).process(new_state("s1"), events[:count], 1))
        print(json.dumps({"inputs_in_one_pass": min(count, len(events)), "record_and_reconcile_s": spent}), flush=True)


def state(app: Path) -> None:
    info, root, catalog = load(app)
    found = Processor(catalog, SessionEngine(root, engine=os.environ.get("ENGINE", "regorus"), **LIMITS)).process(new_state("s1"), events_of(app), 1)["state"]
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
    {"items": items, "record": record, "state": state}[mode](folder, *([numbers] if numbers else []))
