"""Lint, build and graph of a ruleset: what runs before rules are evaluated, never during."""

import json
from pathlib import Path
from typing import Any

from regosaga.adapters.connectors.rego import engine
from regosaga.adapters.connectors.rego.analyze import analyze, sources, type_errors
from regosaga.adapters.connectors.rego.engine import DEFAULT_ENGINE
from regosaga.adapters.connectors.rego.reference import OpaReference
from regosaga.app.evaluation.coverage import Load, Replay, check_scenarios
from regosaga.app.facts.catalog import Catalog
from regosaga.app.facts.naming import InvalidFactError
from regosaga.app.graph.consistency import check_consistency
from regosaga.app.graph.export import generated_files
from regosaga.app.graph.lint import depends_on
from regosaga.app.graph.lint import lint as graph_errors
from regosaga.app.graph.model import Rule, SourceFile, expand
from regosaga.app.graph.schema import facts_schema, schema_text
from regosaga.app.graph.standards import check_standards
from regosaga.compat import app_digest, build_of, library_digest
from regosaga.ruleset import Data

_OWNED = ("*.json", "*.mmd")  # what the tool may delete from its graph folder


def rule_errors(
    rules_dir: Path, catalog: Catalog, rules: list[Rule], files: list[SourceFile], engine_name: str = DEFAULT_ENGINE
) -> list[str]:
    """What is wrong with the rules and the catalog themselves; nothing can be built from them until it is fixed."""
    errors = graph_errors(rules, catalog) + check_standards(rules, files, catalog, rules_dir)
    if not errors:
        errors = type_errors(rules_dir, schema_text(catalog))
    return errors or engine.load_errors(rules_dir, engine_name)


def safety_errors(rules_dir: Path, catalog: Catalog, rules: list[Rule], engine_name: str = DEFAULT_ENGINE) -> list[str]:
    """The part of lint that says whether the rules can run safely; descriptions and layout are not looked at.

    It needs only the rules, the catalog and the `opa` binary, so a runtime can run it where nothing else is shipped.
    """
    errors = graph_errors(rules, catalog) + check_consistency(rules, catalog, facts_schema(catalog))
    if not errors:
        errors = type_errors(rules_dir, schema_text(catalog))
    return errors or engine.load_errors(rules_dir, engine_name)


def data_errors(catalog: Catalog, data: Data | None) -> list[str]:
    """Why the data does not match the data models."""
    try:
        catalog.validate_data(data or {})
    except InvalidFactError as error:
        return [str(error)]
    return []


def derived_records(rules_dir: Path, catalog: Catalog) -> dict[str, Any]:
    """What `manifest.json` records from the rules: the inputs they read, their number and the order of tasks."""
    rules = analyze(rules_dir)
    read = {r.fact for rule in expand(rules) for r in rule.reads if r.fact.startswith("input.")}
    count = sum(1 for rule in rules if rule.kind != "helper")
    return {"inputs": sorted(read), "depends_on": depends_on(rules, catalog), "rules": count}


def manifest_of(rules_dir: Path, catalog: Catalog, engine_name: str = DEFAULT_ENGINE) -> dict[str, Any]:
    """What `manifest.json` must hold for these rules and this catalog."""
    derived = derived_records(rules_dir, catalog)
    app = app_digest(rules_dir, derived["depends_on"])
    build = build_of(app, catalog.digest(), library_digest(), engine_name)
    return {"build": build, "engine": engine_name, **derived}


def stale(rules_dir: Path, wanted: dict[str, Any]) -> bool:
    """Whether `manifest.json` differs from what `build` would write."""
    path = rules_dir / "manifest.json"
    return not path.exists() or engine.read_manifest(rules_dir) != wanted


def build(rules_dir: Path, catalog: Catalog, data: Data | None = None, engine_name: str = DEFAULT_ENGINE) -> list[str]:
    """Write `manifest.json` unless the rules or the data have errors, which are returned."""
    errors = rule_errors(rules_dir, catalog, analyze(rules_dir), sources(rules_dir), engine_name)
    errors += data_errors(catalog, data)
    if not errors:
        wanted = manifest_of(rules_dir, catalog, engine_name)
        if stale(rules_dir, wanted):
            engine.write_manifest(rules_dir, wanted)
    return errors


def scenario_folder(rules_dir: Path, tests: Path | None = None) -> Path:
    """Tests mirror the source tree: the scenarios of `<app>/<aggregate>` are in `tests/<app>/<aggregate>`."""
    return tests or rules_dir.resolve().parent / "tests" / rules_dir.resolve().name


def read_scenarios(folder: Path, kind: str | None = None) -> dict[str, dict[str, Any]]:
    """Scenario files by path; `kind` keeps those with that key, such as `evals`."""
    found = {str(path): json.loads(path.read_text()) for path in sorted(folder.rglob("*.json"))}
    return {path: scenario for path, scenario in found.items() if kind is None or kind in scenario}


def untested(folder: Path, rules: list[Rule]) -> list[str]:
    """Aggregates with rules and no scenario."""
    return [
        f"no scenario test for aggregate {name}: add {folder / name}/<name>.json"
        for name in sorted({rule.file.split("/")[0] for rule in rules if rule.writes})
        if not any((folder / name).glob("*.json"))
    ]


def scenario_errors(  # noqa: PLR0913 - everything a scenario run depends on
    rules_dir: Path,
    catalog: Catalog,
    rules: list[Rule],
    scenarios: dict[str, dict[str, Any]],
    *,
    load: Load | None = None,
    replay: Replay | None = None,
    data: Data | None = None,
    engine_name: str = DEFAULT_ENGINE,
) -> list[str]:
    """Scenarios that fail or show the engine and `opa` apart, or else the rules that never fire.

    Rules that call functions of the library run on the engine alone, without the comparison with `opa`.
    """
    ids = {rule.rule_id: rule.where for rule in rules if rule.writes and rule.rule_id and rule.kind != "helper"}

    def run(folder: str) -> engine.RegoEngine:
        return engine.RegoEngine(folder, processes=1, verify=False, data=data, engine=engine_name)

    def reference(folder: str) -> OpaReference:
        return OpaReference(folder, run(folder).packages, data)

    # opa has no functions of the library, so rules that call them are not compared
    second = None if engine.uses_functions(rules_dir) else reference
    return check_scenarios(catalog, (load or run, second), str(rules_dir), scenarios, ids, replay)


def lint(
    rules_dir: Path | str, catalog: Catalog, data: Data | None = None, engine_name: str = DEFAULT_ENGINE
) -> list[str]:
    """Every problem of the rules, facts and data themselves; empty when they pass. It runs no scenario, writes nothing.

    data: all of it, as the `Ruleset` would get it, such as `load_data(rules_dir)`.

    A `manifest.json`, when present, must be up to date.
    """
    rules_dir = Path(rules_dir)
    errors = rule_errors(rules_dir, catalog, analyze(rules_dir), sources(rules_dir), engine_name)
    errors += data_errors(catalog, data)
    if (
        not errors
        and (rules_dir / "manifest.json").exists()
        and stale(rules_dir, manifest_of(rules_dir, catalog, engine_name))
    ):
        errors = ["manifest.json is out of date: run `regosaga build`"]
    return errors


def scenarios(
    rules_dir: Path | str,
    catalog: Catalog,
    *,
    tests: Path | None = None,
    data: Data | None = None,
    engine_name: str = DEFAULT_ENGINE,
) -> list[str]:
    """What the scenarios of fact sets (`evals`) below the tests folder show; empty when all is well.

    Every aggregate needs one and every rule must fire in one. Each must get what it expects, on the engine that
    runs and on `opa` alike.
    """
    rules_dir = Path(rules_dir)
    rules = analyze(rules_dir)
    folder = scenario_folder(rules_dir, tests)
    found = read_scenarios(folder, "evals")
    return (
        data_errors(catalog, data)
        or untested(folder, rules)
        or scenario_errors(rules_dir, catalog, rules, found, data=data, engine_name=engine_name)
    )


def write_graph(rules_dir: Path, catalog: Catalog) -> Path:
    """Write the graph and diagrams to a temporary folder beside the application, never committed."""
    resolved = rules_dir.resolve()
    folder = resolved.parent / ".tmp" / "rules-graph" / resolved.name
    outputs = generated_files(analyze(rules_dir), catalog, sources(rules_dir))
    folder.mkdir(parents=True, exist_ok=True)
    for name, text in outputs.items():
        (folder / name).write_text(text)
    for path in (p for pattern in _OWNED for p in folder.glob(pattern) if p.name not in outputs):
        path.unlink(missing_ok=True)
    return folder
