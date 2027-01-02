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
print("| System | Longest pass s | State KB | Tasks | Happy run | Faults | Reject | Order indep. | Session problems |")
print("|---|---|---|---|---|---|---|---|---|")
for name in sorted({p.stem for p in folder.glob("app*.static")}):
    s, h, x, f, j = (read(folder / f"{name}.{k}") for k in ("static", "happy", "relaxed", "faults", "reject"))
    run = h if h.get("completed") else x
    stalls = "**stalls**" if "evaluation_failed" in h.get("issues", {}) else "?"
    ok = "completed" if h.get("completed") else mark(h) or stalls

    def mode(m: dict) -> str:
        if mark(m):
            return mark(m)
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

    order = {True: "yes", False: "**NO**", None: "-"}[h.get("order_independent")]
    print(f"| {name[6:]} | {run.get('max_pass_s')} | {run.get('max_state_kb')} | {run.get('instances')} "
          f"| {ok} | {mode(f)} | {mode(j)} | {order} | {mark(s) or s.get('session_problems')} |")  # fmt: skip
