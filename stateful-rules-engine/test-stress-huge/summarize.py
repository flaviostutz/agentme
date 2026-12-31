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


folder = Path(sys.argv[1])
print("| System | Rules | Fact / task types | Largest facts.py lines | 1 eval s | Longest pass s | State KB | Tasks "
      "| Happy run | Faults | Reject | Order indep. | Static problems |")  # fmt: skip
print("|---|---|---|---|---|---|---|---|---|---|---|---|---|")
for name in sorted({p.stem for p in folder.glob("app*.static")}):
    s, r, h, x, f, j = (read(folder / f"{name}.{k}") for k in ("static", "runtime", "happy", "relaxed", "faults", "reject"))
    eval_s = r.get("default_eval2_s") or f"**>10** ({r.get('relaxed_eval1_s')})"
    run = h if h.get("completed") else x
    ok = "completed" if h.get("completed") else ("**stalls**" if "evaluation_failed" in h.get("issues", {}) else "?")

    def mode(m: dict) -> str:
        if not m:
            return "-"
        if "mode" not in m:
            return "**crashed**"
        if m.get("repeated_requests"):
            return f"REPEATED {m['repeated_requests']}"
        if m.get("issues", {}).get("failed"):
            return f"{m['issues']['failed']} refused, reported"
        if m.get("completed"):
            return "ok" + (f", {m['effects_undone']} undone" if m.get("effects_undone") else "")
        return f"{m.get('goal')} {m.get('issues')}"

    problems = sum(s.get(f"{k}_problems", 0) for k in ("lint_graph", "standards", "type")) + len(s.get("load_problems", []))
    order = {True: "yes", False: "**NO**", None: "-"}[h.get("order_independent")]
    print(f"| {name[6:]} | {s.get('rules')} | {s.get('fact_types')} / {s.get('task_types')} | {s.get('max_facts_py_lines')} "
          f"| {eval_s} | {run.get('max_pass_s')} | {run.get('max_state_kb')} | {run.get('instances')} "
          f"| {ok} | {mode(f)} | {mode(j)} | {order} | {problems} |")  # fmt: skip
