"""Turns the runs of run_temporal.sh into one markdown table. usage: python summarize_temporal.py <run>/temporal"""

import json
import sys
from pathlib import Path


def final(path: Path) -> dict:
    """The last line of a run; without one the script was stopped, and the last progress line says how far it got."""
    lines = [json.loads(line) for line in path.read_text().splitlines() if line.startswith("{")]
    cut = next((line["cut"] for line in lines if "cut" in line), 0)
    if done := [line for line in lines if line.get("final")]:
        return done[-1] | {"cut": cut}
    if why := next((line["skipped"] for line in lines if "skipped" in line), ""):
        return {"skipped": why}
    return {"unfinished": next((line for line in reversed(lines) if "at_s" in line), {}), "cut": cut}


print("| Run | Items | Limits | Result | Total s | Requests | Repeated | Runs | History events / MB | State KB "
      "| Slowest query s | Worker / engine MB | Engine issues |")  # fmt: skip
print("|---|---|---|---|---|---|---|---|---|---|---|---|---|")
for path in sorted(Path(sys.argv[1]).glob("*.log")):
    f = final(path)
    if "skipped" in f:
        print(f"| {path.stem} | | | skipped: {f['skipped']} | | | | | | | | | |")
        continue
    if "unfinished" in f:
        why = f"**cut off at {f['cut']} s**" if f["cut"] else "**no result**"
        print(f"| {path.stem} | | | {why}, last seen {f['unfinished']} | | | | | | | | | |")
        continue
    result = "completed" if f["completed"] else "**refused input**" if f["refused"] else "**not completed**"
    if f["cut"]:
        result = f"**cut off at {f['cut']} s**"
    issues = "; ".join(f"{k}: {v}"[:90] for k, v in f["engine_issues"].items())
    print(f"| {path.stem} | {f['items']} | {'raised' if f['relaxed'] else 'default'} | {result} | {f['total_s']} "
          f"| {f['requests']} | {f['repeated']} | {f['runs']} | {f['max_history_events']} / {f['max_history_mb']} "
          f"| {f['max_state_kb']} | {f['max_query_s']} | {f['worker_mb']} / {f['engine_mb']} | {issues} |")  # fmt: skip
