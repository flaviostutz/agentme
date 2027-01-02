"""Time against size of every ladder, as markdown tables. usage: python summarize_ladder.py <run>/ladders

`growth` is k in "time grows as size^k" since the step before: 1 is linear, 2 is quadratic. It follows the seconds,
or the load time where that is the larger. Load is the first evaluation, which also loads rules and data.
"""

import json
import math
import sys
from pathlib import Path


def read(path: Path) -> dict:
    found: dict = {}
    for line in path.read_text().splitlines():
        if line.startswith("{"):
            found.update(json.loads(line))
    return found


steps: dict[str, list[tuple[int, dict]]] = {}
for path in sorted(Path(sys.argv[1]).glob("*.log")):
    name, size = path.stem.rsplit("-", 1)
    steps.setdefault(name, []).append((int(size), read(path)))

for name, found in steps.items():
    print(f"\n### {name}\n\n| Size | Seconds | Load s | Growth | Note |\n|---|---|---|---|---|")
    before = None
    for size, f in found:
        seconds, load, note, growth = f.get("seconds", "-"), f.get("load_s", ""), f.get("note", ""), ""
        measure = None
        if "cut" in f:
            seconds, note = f"**>{f['cut']}**", "cut off"
        elif "skipped" in f:
            seconds, note = "-", "skipped"
        elif "exit" in f:
            note = f"**failed**, exit {f['exit']}"
        elif "seconds" in f:
            measure = max(seconds, load or 0)
            if before and measure > 0 and before[1] > 0:
                growth = f"{math.log(measure / before[1]) / math.log(size / before[0]):.1f}"
        before = (size, measure) if measure is not None else None
        print(f"| {size:,} | {seconds} | {load} | {growth} | {note} |")
