"""Command line: lint, export and simulate rules, and operate sessions."""

import argparse
import asyncio
import hashlib
import importlib
import json
import os
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from temporalio.client import Client

from stateful_rules.adapters.rego import engine
from stateful_rules.adapters.rego.analyze import analyze, sources, type_errors
from stateful_rules.adapters.rego.reference import OpaReference
from stateful_rules.adapters.temporal.runtime import Sessions
from stateful_rules.app.evaluation import monitor
from stateful_rules.app.evaluation.coverage import check_scenarios
from stateful_rules.app.evaluation.follow import follow, outlook
from stateful_rules.app.evaluation.preview import preview, totals
from stateful_rules.app.evaluation.processor import Processor
from stateful_rules.app.evaluation.simulate import simulate
from stateful_rules.app.facts.catalog import Catalog
from stateful_rules.app.graph.changes import check_changes, records
from stateful_rules.app.graph.export import GENERATED, generated_files
from stateful_rules.app.graph.lint import lint
from stateful_rules.app.graph.model import Rule
from stateful_rules.app.graph.schema import schema_text
from stateful_rules.app.graph.standards import check_standards

_OPERATOR = ("approve", "settle", "resolve", "reopen")


def load_catalog(spec: str) -> Catalog:
    """Import a catalog given as `module:attribute`."""
    module, _, attribute = spec.partition(":")
    sys.path.insert(0, str(Path.cwd()))
    return getattr(importlib.import_module(module), attribute or "MODELS")


def load_connectors(spec: str) -> dict[str, Any]:
    """Import connectors by task type, given as `module:attribute`; a function is called."""
    module, _, attribute = spec.partition(":")
    sys.path.insert(0, str(Path.cwd()))
    found = getattr(importlib.import_module(module), attribute or "CONNECTORS")
    return dict(found() if callable(found) else found)


async def _preview(sessions: Sessions, catalog: Catalog, args: argparse.Namespace, now: int) -> dict[str, Any]:
    processor = Processor(catalog, engine.RegoEngine(args.rules))

    async def look(view: Callable[[dict[str, Any]], dict[str, Any]]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        found = await sessions.read(view)
        changed = [p for p in found if p["actions"] or p["goal"] or p["problems"]]
        return {**totals(found), **({"details": changed} if args.details else {})}, found

    result, _ = await look(lambda state: preview(processor, state, now))
    if args.follow:
        for name, accept in (("if_all_accept", True), ("if_all_refuse", False)):
            summed, found = await look(
                lambda state, accept=accept: follow(processor, state, now, accept=accept, hours=args.hours)
            )
            result[name] = {**summed, **outlook(found)}
    return result


async def _reconcile(sessions: Sessions, catalog: Catalog, args: argparse.Namespace, now: int) -> dict[str, Any]:
    asked = await sessions.check_all()
    await asyncio.sleep(args.wait)
    result: dict[str, Any] = {"asked": asked}
    if args.connectors:
        since = now - int(args.since * 3600)
        result["compared"] = await sessions.compare(load_connectors(args.connectors), catalog, since)
        await asyncio.sleep(args.wait)
    found = await sessions.summaries(catalog, int(time.time()))
    waiting = [{"session_id": s["session_id"], "unchecked": s["unchecked"]} for s in found if s["unchecked"]]
    return {**result, "not_frozen": sum(1 for s in found if not s["frozen"]), "unchecked": waiting}


def _descriptions(rules: list[Rule]) -> dict[str, dict[str, str]]:
    """Fingerprints of what each rule does and of what is said about it."""
    return {
        str(rule.rule_id): {
            "logic": rule.logic,
            "text": hashlib.sha256(json.dumps(rule.doc, sort_keys=True).encode()).hexdigest()[:16],
        }
        for rule in rules
        if rule.rule_id and rule.logic
    }


def _manifest_errors(args: argparse.Namespace, catalog: Catalog, rules: list[Rule]) -> list[str]:
    rules_dir = args.rules
    manifest = rules_dir / "manifest.json"
    current = engine.read_manifest(rules_dir) if manifest.exists() else {"version": 0, "hash": ""}
    docs = _descriptions(rules)
    if errors := check_changes(current, catalog, docs, args.confirm):
        return errors
    changed = current["hash"] != engine.digest_of(rules_dir)
    recorded = records(catalog, docs)
    outdated = any(current.get(key) != value for key, value in recorded.items())
    if args.write and (changed or outdated):
        engine.write_manifest(rules_dir, current["version"] + changed, recorded)
        return []
    if changed:
        return ["rules changed without a version bump: run lint with --write"]
    return ["manifest.json is out of date: run lint with --write"] if outdated else []


_OWNED = ("*.json", "*.mmd")  # what the tool may delete from _generated/


def _generated_folder(args: argparse.Namespace) -> Path:
    return args.rules / GENERATED


def _left_over(folder: Path, outputs: dict[str, str]) -> list[Path]:
    return sorted(path for pattern in _OWNED for path in folder.glob(pattern) if path.name not in outputs)


def _stale(folder: Path, outputs: dict[str, str]) -> list[str]:
    errors = [
        f"missing or out of date: {folder / name}"
        for name, text in outputs.items()
        if not (folder / name).exists() or (folder / name).read_text() != text
    ]
    return errors + [f"no longer generated, delete: {path}" for path in _left_over(folder, outputs)]


def _write(folder: Path, outputs: dict[str, str]) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    for name, text in outputs.items():
        (folder / name).write_text(text)
    for path in _left_over(folder, outputs):
        path.unlink()


def _scenario_folder(args: argparse.Namespace) -> Path:
    """Tests mirror the source tree: the scenarios of `<app>/<aggregate>` are in `tests/<app>/<aggregate>`."""
    return args.tests or args.rules.resolve().parent / "tests" / args.rules.resolve().name


def _untested(args: argparse.Namespace, rules: list[Rule]) -> list[str]:
    folder = _scenario_folder(args)
    return [
        f"no scenario test for aggregate {name}: add {folder / name}/<name>.json"
        for name in sorted({rule.file.split("/")[0] for rule in rules if rule.writes})
        if not any((folder / name).glob("*.json"))
    ]


def _scenario_errors(args: argparse.Namespace, catalog: Catalog, rules: list[Rule]) -> list[str]:
    files = sorted(_scenario_folder(args).rglob("*.json"))
    scenarios = {str(path): json.loads(path.read_text()) for path in files}
    ids = {rule.rule_id for rule in rules if rule.writes and rule.rule_id and rule.kind != "helper"}

    def run(folder: str) -> engine.RegoEngine:
        return engine.RegoEngine(folder, processes=1, verify=False)

    def reference(folder: str) -> OpaReference:
        return OpaReference(folder, run(folder).packages)

    return check_scenarios(catalog, (run, reference), str(args.rules), scenarios, ids)


def run_lint(args: argparse.Namespace) -> int:
    """Check rules, catalog and generated files; with --write, regenerate them and bump the version."""
    catalog = load_catalog(args.catalog)
    rules, files = analyze(args.rules), sources(args.rules)
    connectors = load_connectors(args.connectors) if args.connectors else None
    errors = lint(rules, catalog) + check_standards(rules, files, catalog, args.rules, connectors)
    errors += _untested(args, rules)
    if not errors:
        errors = type_errors(args.rules, schema_text(catalog))
    if not errors:
        errors = engine.load_errors(args.rules)
    if not errors:
        errors = _manifest_errors(args, catalog, rules)
    if not errors:
        outputs = generated_files(rules, catalog, files)
        if args.write:
            _write(_generated_folder(args), outputs)
        errors = _stale(_generated_folder(args), outputs)
    if not errors:  # last, so a new rule can be written and simulated before its scenario exists
        errors = _scenario_errors(args, catalog, rules)
    for error in errors:
        print(error, file=sys.stderr)
    print(f"{len(errors)} problem(s)")
    return 1 if errors else 0


def run_graph(args: argparse.Namespace) -> int:
    """Write the generated files of the application, or fail when they are stale."""
    catalog = load_catalog(args.catalog)
    outputs = generated_files(analyze(args.rules), catalog, sources(args.rules))
    if args.check:
        errors = _stale(_generated_folder(args), outputs)
        for error in errors:
            print(error, file=sys.stderr)
        return 1 if errors else 0
    _write(_generated_folder(args), outputs)
    return 0


def _differences(processor: Processor, scenario: dict[str, Any]) -> list[str]:
    """What a scenario did other than what it expects: the goal and the calls, as `<op> <task>`."""
    result = simulate(processor, scenario["events"], load_rules=engine.RegoEngine)
    calls = [command.split(" ", 1) for step in result["steps"] for command in step["commands"]]
    found = {"goal": result["steps"][-1]["goal"], "commands": [f"{op} {key.split('.')[2]}" for op, key in calls]}
    expected = scenario["expect"]
    return [
        f"{key}: expected {expected.get(key)}, got {found[key]}" for key in found if expected.get(key) != found[key]
    ]


def run_scenarios(args: argparse.Namespace) -> int:
    """Run every business scenario under the tests folder; nothing external is called."""
    processor = Processor(load_catalog(args.catalog), engine.RegoEngine(args.rules))
    files = sorted(_scenario_folder(args).rglob("*.json"))
    failed = 0
    for path in files:
        differences = _differences(processor, json.loads(path.read_text()))
        failed += bool(differences)
        for difference in differences:
            print(f"{path}: {difference}", file=sys.stderr)
    print(f"{len(files)} scenario(s), {failed} failed")
    return 1 if failed or not files else 0


def run_simulate(args: argparse.Namespace) -> int:
    """Print what the rules do with a scenario file; nothing external is called."""
    processor = Processor(load_catalog(args.catalog), engine.RegoEngine(args.rules))
    print(json.dumps(simulate(processor, json.loads(args.events.read_text()), load_rules=engine.RegoEngine), indent=1))
    return 0


async def run_session(args: argparse.Namespace) -> int:
    """Read or operate one session through Temporal."""
    client = await Client.connect(args.address, namespace=args.namespace)
    sessions = Sessions(client, task_queue=args.task_queue)
    catalog = load_catalog(args.catalog)
    now = int(time.time())
    result: Any
    if args.command == "send":
        value = json.loads(args.value)
        catalog.validate_input(args.name, value)
        result = await sessions.send_input(args.session, args.name, value)
    elif args.command in _OPERATOR:
        event = {"kind": args.command, "instance": args.instance, "evidence": args.evidence}
        result = await sessions.send(args.session, {**event, "actor": os.environ.get("USER", "cli")})
    elif args.command == "sessions":
        result = await sessions.summaries(catalog, now)
    elif args.command == "stuck":
        result = [s for s in await sessions.summaries(catalog, now) if s["stuck"]]
    elif args.command == "preview":
        result = await _preview(sessions, catalog, args, now)
    elif args.command == "reconcile":
        result = await _reconcile(sessions, catalog, args, now)
    elif args.command == "replay":
        result = await sessions.replay(json.loads(args.events.read_text()))
    elif args.command == "show":
        state = await sessions.state(args.session)
        result = {"summary": monitor.summary(state, catalog, now), "facts": monitor.facts_of(state, catalog)}
    else:
        result = monitor.explain(await sessions.state(args.session), catalog, args.instance)
    print(json.dumps(result, indent=1))
    return 0


def _check_options(check: argparse.ArgumentParser, scenarios: argparse.ArgumentParser) -> None:
    check.add_argument("--write", action="store_true", help="regenerate _generated/ and bump manifest.json")
    check.add_argument(
        "--confirm", action="append", default=[], help="rule whose description holds, or removed rule or task"
    )
    check.add_argument("--connectors", default="", help="module:attribute, to check where each connector lives")
    for command in (check, scenarios):
        command.add_argument("--tests", type=Path, help="default <rules>/../tests/<rules name>")


def parser() -> argparse.ArgumentParser:
    """Argument parser of the `stateful-rules` command."""
    root = argparse.ArgumentParser(prog="stateful-rules", description=__doc__)
    commands = root.add_subparsers(dest="command", required=True)
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--catalog", required=True, help="module:attribute of the Catalog")
    for name in ("lint", "graph", "simulate", "scenarios"):
        command = commands.add_parser(name, parents=[common])
        command.add_argument("--rules", type=Path, required=True)
    _check_options(commands.choices["lint"], commands.choices["scenarios"])
    commands.choices["graph"].add_argument("--check", action="store_true", help="fail when stale")
    commands.choices["simulate"].add_argument("--events", type=Path, required=True, help="JSON list of events")
    remote = argparse.ArgumentParser(add_help=False, parents=[common])
    remote.add_argument("--address", default="localhost:7233")
    remote.add_argument("--namespace", default="default")
    remote.add_argument("--task-queue", default="stateful-rules")
    every = ("sessions", "stuck", "preview", "reconcile", "replay")
    for name in ("send", "show", "explain", *every, *_OPERATOR):
        command = commands.add_parser(name, parents=[remote])
        if name not in every:
            command.add_argument("session")
        if name == "send":
            command.add_argument("name")
            command.add_argument("value", help="JSON")
        if name == "preview":
            command.add_argument("--rules", type=Path, required=True, help="ruleset to try on open sessions")
            command.add_argument("--details", action="store_true", help="list every session that would change")
            command.add_argument("--follow", action="store_true", help="also simulate what later replies would cause")
            command.add_argument("--hours", type=float, default=24, help="how far --follow looks ahead")
        if name == "replay":
            command.add_argument("--events", type=Path, required=True, help="JSON list of input events, in order")
        if name == "reconcile":
            command.add_argument("--wait", type=float, default=10, help="seconds before reading the answers")
            command.add_argument("--connectors", default="", help="module:attribute of the connectors by task type")
            command.add_argument("--since", type=float, default=24, help="hours covered by the lists of the parties")
        if name == "explain":
            command.add_argument("instance")
        if name in _OPERATOR:
            command.add_argument("--instance", default="")
            command.add_argument("--evidence", default="")
    return root


def main(argv: list[str] | None = None) -> int:
    """Run one command."""
    args = parser().parse_args(argv)
    if args.command == "lint":
        return run_lint(args)
    if args.command == "graph":
        return run_graph(args)
    if args.command == "simulate":
        return run_simulate(args)
    if args.command == "scenarios":
        return run_scenarios(args)
    return asyncio.run(run_session(args))


if __name__ == "__main__":
    raise SystemExit(main())
