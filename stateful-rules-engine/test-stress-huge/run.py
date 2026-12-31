"""Measures one generated application: source size, build and lint stages, evaluation, and dry runs.

usage: python run.py <app folder> <static|runtime|dry> [happy|faults|reject]
Prints one JSON object per line as each figure becomes known, so a timeout still leaves figures.
"""

import importlib
import json
import random
import sys
import time
from collections import Counter
from pathlib import Path

from stateful_rules.adapters.connectors.rego import engine as rego
from stateful_rules.adapters.connectors.rego.analyze import analyze, sources, type_errors
from stateful_rules.app.evaluation.loop import SessionLoop
from stateful_rules.app.evaluation.processor import Processor, new_state
from stateful_rules.app.evaluation.views import issues_of, project
from stateful_rules.app.graph.export import generated_files
from stateful_rules.app.graph.lint import depends_on, lint
from stateful_rules.app.graph.schema import schema_text
from stateful_rules.app.graph.standards import check_standards

RELAXED = {"timeout": 900, "max_mb": 7000}


def out(**figures) -> None:
    print(json.dumps(figures), flush=True)


def timed(name, function):
    start = time.perf_counter()
    value = function()
    out(**{f"{name}_s": round(time.perf_counter() - start, 2)})
    return value


def load(app: Path):
    sys.path.insert(0, str(app))
    info = json.loads((app / "info.json").read_text())
    package = info["package"]
    models = timed("import_catalog", lambda: importlib.import_module(f"{package}.models").MODELS)
    connectors = importlib.import_module(f"{package}.connectors").CONNECTORS
    return info, app / package, models, connectors


def metadata_share(files: list[Path]) -> int:
    """How much of the words in rule files are metadata comments."""
    lines = [line for path in files for line in path.read_text().splitlines()]
    comments = sum(len(line.split()) for line in lines if line.startswith("#"))
    return comments * 100 // sum(len(line.split()) for line in lines)


def static(app: Path) -> None:
    info, root, catalog, connectors = load(app)
    regos = list(root.rglob("*.rego"))
    python = [p for p in root.rglob("*.py") if p.stat().st_size]
    lines = {p: len(p.read_text().splitlines()) for p in [*regos, *python]}
    out(
        aggregates=info["aggregates"], fact_types=len(catalog.facts), task_types=len(catalog.tasks),
        goals=len(catalog.goals), rego_files=len(regos), source_files=len(lines), source_lines=sum(lines.values()),
        max_rego_words=max(len(p.read_text().split()) for p in regos),
        max_facts_py_lines=max(v for p, v in lines.items() if p.name == "facts.py"),
        models_py_lines=lines[root / "models.py"], rego_kb=sum(p.stat().st_size for p in regos) // 1024,
        metadata_word_percent=metadata_share(regos),
    )  # fmt: skip
    rules = timed("analyze", lambda: analyze(root))
    files = timed("sources", lambda: sources(root))
    out(rules=sum(r.kind != "helper" for r in rules))
    problems = timed("lint_graph", lambda: lint(rules, catalog))
    out(lint_graph_problems=len(problems), first=problems[:2])
    problems = timed("lint_standards", lambda: check_standards(rules, files, catalog, root, connectors))
    out(standards_problems=len(problems), first_standards=problems[:2])
    schema = timed("schema", lambda: schema_text(catalog))
    out(schema_kb=len(schema) // 1024)
    problems = timed("type_errors", lambda: type_errors(root, schema))
    out(type_problems=len(problems), first_type=[p[:400] for p in problems[:1]])
    problems = timed("load_errors", lambda: rego.load_errors(root))
    out(load_problems=problems[:2])
    derived = {
        "inputs": sorted({x.fact for r in rules for x in r.reads if x.fact.startswith("input.")}),
        "depends_on": timed("depends_on", lambda: depends_on(rules, catalog)),
    }
    rego.write_manifest(root, {"catalog": catalog.digest(), **derived})
    generated = timed("generated_files", lambda: generated_files(rules, catalog, files))
    mermaid = {n: t for n, t in generated.items() if n.endswith(".mmd")}
    out(
        graph_json_kb=len(generated["rules-all-graph.json"]) // 1024,
        graph_json_lines=generated["rules-all-graph.json"].count("\n"),
        roots_mmd_kb=round(len(generated["rules-roots.mmd"]) / 1024, 1),
        max_mmd_kb=round(max(map(len, mermaid.values())) / 1024, 1),
        max_mmd_edges=max(t.count("-->") for t in mermaid.values()),
        mmd_over_github_limit=sum(len(t) > 50_000 or t.count("-->") > 500 for t in mermaid.values()),
        manifest_kb=(root / "manifest.json").stat().st_size // 1024,
    )  # fmt: skip


def peak_mb(engine) -> int:
    peak = 0
    for child in list(engine._idle.queue):
        if child is not None:
            status = Path(f"/proc/{child.process.pid}/status").read_text()
            peak = max(peak, int(status.split("VmHWM:")[1].split()[0]) // 1024)
    return peak


def runtime(app: Path) -> None:
    """One evaluation of all inputs, then one pass, under default and relaxed limits."""
    info, root, catalog, _ = load(app)
    events = [{"id": f"e{n}", **e} for n, e in enumerate(json.loads((app / "events.json").read_text()))]
    state = new_state("s1")
    for event in events:
        state["facts"][event["name"]] = {"value": event["value"], "version": 1, "sequence": None, "source": {}}
    facts = project(state, catalog, {}, {})
    out(input_facts=len(events), facts_kb=len(json.dumps(facts)) // 1024)
    for label, limits in (("default", {}), ("relaxed", RELAXED)):
        engine = rego.RegoEngine(root, processes=1, **limits)
        for attempt in (1, 2):
            start = time.perf_counter()
            try:
                result = engine.evaluate(facts)
            except Exception as error:  # noqa: BLE001
                out(**{f"{label}_eval_error": str(error)[:200], f"{label}_eval_s": round(time.perf_counter() - start, 2)})
                break
            out(**{f"{label}_eval{attempt}_s": round(time.perf_counter() - start, 3), "outputs": len(result.emits),
                   "child_peak_mb": peak_mb(engine)})  # fmt: skip
        else:
            return


class Clocked:
    """Counts evaluations and their time."""

    def __init__(self, engine) -> None:
        self.engine, self.depends_on, self.calls, self.seconds = engine, engine.depends_on, 0, 0.0

    def evaluate(self, facts):
        start = time.perf_counter()
        try:
            return self.engine.evaluate(facts)
        finally:
            self.calls, self.seconds = self.calls + 1, self.seconds + time.perf_counter() - start


class Party:
    """Every desk at once. It remembers the effects outside, to check nothing is repeated or left behind."""

    def __init__(self, mode: str) -> None:
        self.mode, self.rng = mode, random.Random(7)
        self.sent: Counter = Counter()
        self.effects: dict[str, str] = {}
        self.rejected_one = False

    def answer(self, call) -> list[tuple[str, dict]]:
        """(op, outcome) pairs; the first answers the call, later ones arrive as extra events."""
        key, op = call["instance"], call["op"]
        if op == "invoke":
            self.sent[key] += 1
            decision = "approved"
            if self.mode == "reject" and self.sent.total() > 1 and not self.rejected_one and ".review." in key:
                decision, self.rejected_one = "rejected", True
            done = {"outcome": "applied", "ref": f"r-{key}"[:300], "data": {"decision": decision}}
            roll = self.rng.random() if self.mode == "faults" else 1
            if roll < 0.10:  # happened, answer lost
                self.effects[key] = "applied"
                return [(op, {"outcome": "unknown", "raised": True, "detail": "timeout"})]
            if roll < 0.15:
                return [(op, {"outcome": "refused", "detail": "no"})]
            self.effects[key] = "applied"
            return [(op, done), ("reply", done)] if roll < 0.20 else [(op, done)]
        if op in ("cancel", "compensate"):
            self.effects[key] = "undone"
            return [(op, {"outcome": "applied"})]
        undo = op == "status_undo"
        known = self.effects.get(key)
        if known == ("undone" if undo else "applied"):
            done = {"outcome": "applied", "ref": f"r-{key}"[:300]}
            return [(op, done if undo else {**done, "data": {"decision": "approved"}})]
        return [(op, {"outcome": "not_found"})]


def drive(processor, party, events, *, limit_s: float):
    """Run one session to rest in virtual time through the loop the workflow uses."""
    loop, now, started = SessionLoop({}), 1, time.perf_counter()
    figures = {"passes": 0, "max_pass_s": 0.0, "max_state_kb": 0, "max_batch": 0, "calls": 0, "pass_failed": 0}
    queue, closed, rest = [], False, 0
    for event in events:
        loop.receive(dict(event))
    while time.perf_counter() - started < limit_s and figures["passes"] < 600:
        calls = loop.start_polls(now)
        if loop.ready(now):
            batch = loop.take()
            start = time.perf_counter()
            try:
                result = processor.process(loop.state or new_state("s1"), batch, now, busy=sorted(loop.running))
            except Exception as error:  # noqa: BLE001
                figures["pass_failed"] += 1
                out(pass_error=f"{type(error).__name__}: {error}"[:200])
                break
            spent = time.perf_counter() - start
            figures["passes"] += 1
            figures["max_pass_s"] = round(max(figures["max_pass_s"], spent), 2)
            figures["max_batch"] = max(figures["max_batch"], len(batch))
            figures["max_state_kb"] = max(figures["max_state_kb"], len(json.dumps(result["state"])) // 1024)
            calls += loop.absorb(result, now)
            out(progress=figures["passes"], pass_s=round(spent, 2), commands=len(calls), events=len(batch),
                state_kb=len(json.dumps(result["state"])) // 1024,
                eval_failed=result["state"]["issues"].get("issue.engine.rules", {}).get("evaluation_failed", [{}])[0].get("detail"))  # fmt: skip
            if result["state"]["eval_failed"]:
                rest += 1
                if rest > 2:
                    break
        for call in calls:
            figures["calls"] += 1
            answers = party.answer(call)
            queue.append((call, answers[0][1]))
            for op, extra in answers[1:]:
                loop.receive({"id": f"x{figures['calls']}", "kind": "outcome", "op": op,
                              "instance": call["instance"], **extra})  # fmt: skip
        if queue:
            for call, outcome in queue:
                loop.finish(call, outcome, now)
            queue = []
            now += 1
            continue
        if loop.ready(now):
            continue
        if not closed and not (loop.state or {}).get("sealed"):
            closed = True
            loop.receive({"id": "close", "kind": "input", "name": "input.case.closure", "value": {"reason": "done"}})
            continue
        due = loop.deadline()
        if due is None or due > 100_000 or loop.finished():
            break
        now = max(now + 1, due)
    figures["wall_s"] = round(time.perf_counter() - started, 1)
    figures["timed_out"] = time.perf_counter() - started >= limit_s
    return loop, now, figures


def dry(app: Path, mode: str) -> None:
    info, root, catalog, _ = load(app)
    events = [{"id": f"e{n}", **e} for n, e in enumerate(json.loads((app / "events.json").read_text()))]
    limits = {} if info.get("limits") != "relaxed" else RELAXED
    if "--relaxed" in sys.argv:
        limits = RELAXED
    engine = Clocked(rego.RegoEngine(root, processes=1, **limits))
    processor = Processor(catalog, engine)
    party = Party(mode)
    loop, now, figures = drive(processor, party, events, limit_s=float(info.get("limit_s", 420)))
    state = loop.state or new_state("s1")
    issues = issues_of(state, catalog)
    kinds = Counter(p["kind"] for items in issues.values() for item in items.values() for p in item["events"])
    out(
        mode=mode, **figures, evaluations=engine.calls, eval_total_s=round(engine.seconds, 1),
        instances=len(state["instances"]), goal=state["goal"], completed=state["completed"], issues=dict(kinds),
        repeated_requests=sum(c > 1 for c in party.sent.values()), requests=len(party.sent),
        effects_standing=sum(v == "applied" for v in party.effects.values()),
        effects_undone=sum(v == "undone" for v in party.effects.values()),
        cap_hit="state_size" in state["issues"].get("issue.engine.rules", {}),
        history_mb_estimate=round(figures["passes"] * 2 * figures["max_state_kb"] / 1024, 1),
    )  # fmt: skip
    if mode == "happy" and state["goal"] and not figures["timed_out"] and figures["wall_s"] < 60:
        shuffled = events[:]
        random.Random(3).shuffle(shuffled)
        other, _, _ = drive(processor, Party(mode), shuffled, limit_s=120)
        same = sorted(state["outputs"]) == sorted(other.state["outputs"]) and all(
            state["outputs"][k]["value"] == other.state["outputs"][k]["value"] for k in state["outputs"]
        )
        out(order_independent=same and state["goal"] == other.state["goal"])


if __name__ == "__main__":
    folder, phase = Path(sys.argv[1]).resolve(), sys.argv[2]
    if phase == "static":
        static(folder)
    elif phase == "runtime":
        runtime(folder)
    else:
        dry(folder, sys.argv[3])
