"""Build, lint and scenarios of a session application: the rules tooling of regosaga plus what sessions add."""

from collections.abc import Mapping
from pathlib import Path
from typing import Any

from regosaga import (
    DEFAULT_ENGINE,
    Data,
    analyze,
    build_of,
    data_errors,
    derived_records,
    read_scenarios,
    rule_errors,
    safety_errors,
    scenario_errors,
    scenario_folder,
    sources,
    stale,
    untested,
    write_manifest,
)
from temposaga.app.facts.catalog import Catalog
from temposaga.app.graph.lint import replay, session_errors, startup_errors
from temposaga.compat import library_digest, session_app_digest


def manifest_of(rules_dir: Path, catalog: Catalog, engine_name: str = DEFAULT_ENGINE) -> dict[str, Any]:
    """What `manifest.json` must hold for a session worker."""
    derived = derived_records(rules_dir, catalog)
    app = session_app_digest(rules_dir, derived["depends_on"])
    build = build_of(app, catalog.digest(), library_digest(), engine_name)
    return {"build": build, "engine": engine_name, **derived}


def _static_errors(
    rules_dir: Path, catalog: Catalog, connectors: Mapping[str, Any] | None, engine_name: str
) -> list[str]:
    rules, files = analyze(rules_dir), sources(rules_dir)
    return rule_errors(rules_dir, catalog, rules, files, engine_name) + session_errors(
        rules, catalog, rules_dir, connectors
    )


def build(
    rules_dir: Path,
    catalog: Catalog,
    connectors: Mapping[str, Any] | None = None,
    data: Data | None = None,
    engine_name: str = DEFAULT_ENGINE,
) -> list[str]:
    """Write `manifest.json` unless the application or its data have errors, which are returned."""
    errors = _static_errors(rules_dir, catalog, connectors, engine_name) + data_errors(catalog, data)
    if not errors:
        wanted = manifest_of(rules_dir, catalog, engine_name)
        if stale(rules_dir, wanted):
            write_manifest(rules_dir, wanted)
    return errors


def lint(
    rules_dir: Path,
    catalog: Catalog,
    connectors: Mapping[str, Any] | None = None,
    data: Data | None = None,
    engine_name: str = DEFAULT_ENGINE,
) -> list[str]:
    """Rules lint, the session checks and an up-to-date build; runs no scenario and writes nothing."""
    errors = _static_errors(rules_dir, catalog, connectors, engine_name) + data_errors(catalog, data)
    if not errors and stale(rules_dir, manifest_of(rules_dir, catalog, engine_name)):
        errors = ["manifest.json is out of date: run `temposaga build`"]
    return errors


def scenarios(
    rules_dir: Path,
    catalog: Catalog,
    *,
    tests: Path | None = None,
    data: Data | None = None,
    engine_name: str = DEFAULT_ENGINE,
) -> tuple[int, list[str]]:
    """How many scenarios there are, and what they show; see `regosaga.scenarios`. Nothing external is called."""
    rules = analyze(rules_dir)
    folder = scenario_folder(rules_dir, tests)
    found = read_scenarios(folder)
    errors = (
        data_errors(catalog, data)
        or untested(folder, rules)
        or scenario_errors(rules_dir, catalog, rules, found, replay=replay, data=data, engine_name=engine_name)
    )
    return len(found), errors


def startup_lint(
    rules_dir: Path, catalog: Catalog, connectors: Mapping[str, Any], engine_name: str = DEFAULT_ENGINE
) -> list[str]:
    """What a worker checks before it takes work: that rules, catalog and connectors can run together."""
    rules = analyze(rules_dir)
    return safety_errors(rules_dir, catalog, rules, engine_name) + startup_errors(rules, catalog, connectors)
