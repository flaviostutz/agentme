"""Turns the result files of run_all.sh into one markdown table. usage: python summarize.py <run folder>/results"""

import json
import sys
from pathlib import Path


def read(path: Path) -> dict:
    found: dict = {}
    if path.exists():
        for line in path.read_text().splitlines():
            if line.startswith("{") and '"progress"' not in line:
                found.update(json.loads(line))
    return found


def mark(found: dict) -> str:
    """How a test that gave no result ended; empty for one that finished."""
    return "skipped" if "skipped" in found else f"**>{found['cut']} s**" if "cut" in found else ""


folder = Path(sys.argv[1])
print(
    "| System | Rules | Fact / task types | Largest facts.py lines | 1 round s | Whole eval s | Rounds | Static problems |"
)
print("|---|---|---|---|---|---|---|---|")
for name in sorted({p.stem for p in folder.glob("app*.static")}):
    s, r = (read(folder / f"{name}.{k}") for k in ("static", "runtime"))
    eval_s = r.get("default_eval2_s") or mark(r) or f"**>10** ({r.get('relaxed_eval1_s')})"
    problems = mark(s) or sum(s.get(f"{k}_problems", 0) for k in ("lint_graph", "standards", "type")) + len(
        s.get("load_problems", [])
    )
    print(f"| {name[6:]} | {s.get('rules')} | {s.get('fact_types')} / {s.get('task_types')} | {s.get('max_facts_py_lines')} "
          f"| {eval_s} | {r.get('ruleset_eval_s', mark(r))} | {r.get('rounds', mark(r))} | {problems} |")  # fmt: skip
