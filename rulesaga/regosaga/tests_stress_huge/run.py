"""Measures the rules of one generated application: source size, lint stages and evaluation.

usage: python run.py <app folder> <static|runtime>
Prints one JSON object per line as each figure becomes known, so a timeout still leaves figures.
"""

import importlib
import json
import os
import sys
import time
from pathlib import Path

from regosaga import put_fact, Ruleset
from regosaga.adapters.connectors.rego import engine as rego
from regosaga.adapters.connectors.rego.analyze import analyze, sources, type_errors
from regosaga.app.graph.export import generated_files
from regosaga.app.graph.lint import depends_on, lint
from regosaga.app.graph.schema import schema_text
from regosaga.app.graph.standards import check_standards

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
    return info, app / package, models


def facts_of(events: list[dict]) -> dict:
    """The input facts of the events of an application, as rules read them."""
    facts: dict = {}
    for event in events:
        put_fact(facts, event["name"], event["value"])
    return facts


def metadata_share(files: list[Path]) -> int:
    """How much of the words in rule files are metadata comments."""
    lines = [line for path in files for line in path.read_text().splitlines()]
    comments = sum(len(line.split()) for line in lines if line.startswith("#"))
    return comments * 100 // sum(len(line.split()) for line in lines)


def static(app: Path) -> None:
    info, root, catalog = load(app)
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
    problems = timed("lint_standards", lambda: check_standards(rules, files, catalog, root))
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
    rego.write_manifest(root, {"build": "stress", **derived})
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
    """One round on all inputs, then a whole `eval`, under default and relaxed limits."""
    info, root, catalog = load(app)
    events = [{"id": f"e{n}", **e} for n, e in enumerate(json.loads((app / "events.json").read_text()))]
    facts = facts_of(events)
    out(input_facts=len(events), facts_kb=len(json.dumps(facts)) // 1024)
    for label, limits in (("default", {}), ("relaxed", RELAXED)):
        engine = rego.RegoEngine(root, processes=1, verify=False, engine=os.environ.get("ENGINE", "regorus"), **limits)
        for attempt in (1, 2):
            start = time.perf_counter()
            try:
                result = engine.evaluate(facts)
            except Exception as error:  # noqa: BLE001
                out(
                    **{
                        f"{label}_eval_error": str(error)[:200],
                        f"{label}_eval_s": round(time.perf_counter() - start, 2),
                    }
                )
                break
            out(**{f"{label}_eval{attempt}_s": round(time.perf_counter() - start, 3), "outputs": len(result.emits),
                   "child_peak_mb": peak_mb(engine)})  # fmt: skip
        else:
            start = time.perf_counter()
            done = Ruleset(root, catalog, processes=1, engine=os.environ.get("ENGINE", "regorus"), **limits).eval(
                facts, 1
            )
            out(ruleset_eval_s=round(time.perf_counter() - start, 2), rounds=done.rounds)
            return


if __name__ == "__main__":
    folder, phase = Path(sys.argv[1]).resolve(), sys.argv[2]
    {"static": static, "runtime": runtime}[phase](folder)
