"""Command line: lint, export and simulate rules, and operate sessions."""

import argparse
import asyncio
import importlib
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

from temporalio.client import Client

from stateful_rules.adapters.connectors.rego import engine
from stateful_rules.adapters.connectors.rego.analyze import analyze, sources, type_errors
from stateful_rules.adapters.connectors.rego.reference import OpaReference
from stateful_rules.adapters.temporal.operations import Operations
from stateful_rules.adapters.temporal.runtime import Sessions
from stateful_rules.app.evaluation import monitor
from stateful_rules.app.evaluation.coverage import check_scenarios
from stateful_rules.app.evaluation.processor import Processor
from stateful_rules.app.evaluation.simulate import simulate
from stateful_rules.app.facts.catalog import Catalog
from stateful_rules.app.graph.export import GENERATED, generated_files
from stateful_rules.app.graph.lint import depends_on, lint
from stateful_rules.app.graph.model import Rule, SourceFile, expand
from stateful_rules.app.graph.schema import schema_text
from stateful_rules.app.graph.standards import check_standards

_OPERATOR = ("approve", "settle", "resolve", "reopen", "pause", "resume", "undo")
_CRISIS = ("search", "stops", "stop", "lift")  # not about one session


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


_OWNED = ("*.json", "*.mmd")  # what the tool may delete from _generated/


def _current(args: argparse.Namespace, catalog: Catalog, rules: list[Rule]) -> tuple[dict[str, Any], dict[str, Any]]:
    """What the manifest holds, and what it must hold for these rules and this catalog."""
    path = args.rules / "manifest.json"
    manifest = engine.read_manifest(args.rules) if path.exists() else {}
    read = {r.fact for rule in expand(rules) for r in rule.reads if r.fact.startswith("input.")}
    derived = {"inputs": sorted(read), "depends_on": depends_on(rules, catalog)}
    return manifest, {"build": engine.build_of(engine.digest_of(args.rules), catalog.digest()), **derived}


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
    ids = {rule.rule_id: rule.where for rule in rules if rule.writes and rule.rule_id and rule.kind != "helper"}

    def run(folder: str) -> engine.RegoEngine:
        return engine.RegoEngine(folder, processes=1, verify=False)

    def reference(folder: str) -> OpaReference:
        return OpaReference(folder, run(folder).packages)

    return check_scenarios(catalog, (run, reference), str(args.rules), scenarios, ids)


def _rule_errors(args: argparse.Namespace, catalog: Catalog, rules: list[Rule], files: list[SourceFile]) -> list[str]:
    """What is wrong with the rules and the catalog themselves; nothing can be built from them until it is fixed."""
    connectors = load_connectors(args.connectors) if args.connectors else None
    errors = lint(rules, catalog) + check_standards(rules, files, catalog, args.rules, connectors)
    if not errors:
        errors = type_errors(args.rules, schema_text(catalog))
    return errors or engine.load_errors(args.rules)


def _report(errors: list[str]) -> int:
    for error in errors:
        print(error, file=sys.stderr)
    print(f"{len(errors)} problem(s)")
    return 1 if errors else 0


def run_build(args: argparse.Namespace) -> int:
    """Write manifest.json and _generated/."""
    catalog = load_catalog(args.catalog)
    rules, files = analyze(args.rules), sources(args.rules)
    errors = _rule_errors(args, catalog, rules, files)
    if not errors:
        manifest, wanted = _current(args, catalog, rules)
        if manifest != wanted:
            derived = {key: wanted[key] for key in ("inputs", "depends_on")}
            engine.write_manifest(args.rules, {"catalog": catalog.digest(), **derived})
        _write(_generated_folder(args), generated_files(rules, catalog, files))
    return _report(errors)


def run_lint(args: argparse.Namespace) -> int:
    """Check rules, catalog, that the build is up to date, and the scenarios; nothing is written."""
    catalog = load_catalog(args.catalog)
    rules, files = analyze(args.rules), sources(args.rules)
    errors = _rule_errors(args, catalog, rules, files) + _untested(args, rules)
    if not errors:
        manifest, wanted = _current(args, catalog, rules)
        if manifest != wanted:
            errors = ["manifest.json is out of date: run `stateful-rules build`"]
    if not errors:
        stale = _stale(_generated_folder(args), generated_files(rules, catalog, files))
        errors = [f"{error} (run `stateful-rules build`)" for error in stale]
    return _report(errors or _scenario_errors(args, catalog, rules))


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
    result = simulate(processor, scenario["events"])
    calls = [command.split(" ", 1) for step in result["steps"] for command in step["commands"]]
    found = {
        "goal": result["steps"][-1]["goal"],
        "commands": [f"{op} {'.'.join(key.split('.')[2:4])}" for op, key in calls],
    }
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
    print(json.dumps(simulate(processor, json.loads(args.events.read_text())), indent=1))
    return 0


async def _crisis(operations: Operations, args: argparse.Namespace, actor: str) -> dict[str, Any]:
    if args.command == "history":
        return await operations.history(args.session, limit=args.limit, cursor=args.cursor)
    if args.command == "search":
        return await operations.search(args.label, args.goal, limit=args.limit, cursor=args.cursor)
    if args.command == "stops":
        return await operations.stops()
    chosen = {"ops": args.op} if args.op else {}
    if args.command == "stop":
        return await operations.stop(args.task, actor=actor, reason=args.reason, **chosen)
    return await operations.lift(args.task, actor=actor, rate=args.rate, **chosen)


async def run_session(args: argparse.Namespace) -> int:
    """Read or operate one session through Temporal."""
    client = await Client.connect(args.address, namespace=args.namespace)
    sessions = Sessions(client, task_queue=args.task_queue)
    catalog = load_catalog(args.catalog)
    now = int(time.time())
    # no command here shows what a session waits for, which is all `inputs` is for
    operations = Operations(client, catalog, inputs=(), task_queue=args.task_queue)
    actor = os.environ.get("USER", "cli")
    result: Any
    if args.command == "send":
        value = json.loads(args.value)
        catalog.validate_input(args.name, value)
        result = await sessions.send_input(args.session, args.name, value)
    elif args.command in _OPERATOR:
        given = {"instance": args.instance, "evidence": args.evidence}
        result = await operations.act(args.session, args.command, actor=actor, **given)
    elif args.command in (*_CRISIS, "history"):
        result = await _crisis(operations, args, actor)
    elif args.command == "sessions":
        result = await sessions.summaries(catalog, now)
    elif args.command == "stuck":
        result = [s for s in await sessions.summaries(catalog, now) if s["stuck"]]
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


def _check_options(
    build: argparse.ArgumentParser, check: argparse.ArgumentParser, scenarios: argparse.ArgumentParser
) -> None:
    for command in (build, check):
        command.add_argument("--connectors", default="", help="module:attribute, to check where each connector lives")
    for command in (check, scenarios):
        command.add_argument("--tests", type=Path, help="default <rules>/../tests/<rules name>")


def _operations_options(commands: Any, remote: argparse.ArgumentParser) -> None:
    found = {name: commands.add_parser(name, parents=[remote]) for name in (*_CRISIS, "history")}
    found["search"].add_argument("--label", action="append", default=[], help="such as tag.customer_id:c-42")
    found["search"].add_argument("--goal")
    found["search"].add_argument("--limit", type=int, default=50)
    found["search"].add_argument("--cursor")
    found["history"].add_argument("session")
    found["history"].add_argument("--limit", type=int, default=200)
    found["history"].add_argument("--cursor", type=int, default=0)
    for name in ("stop", "lift"):
        found[name].add_argument("task", help="task type, such as task.payment.charge")
        found[name].add_argument("--op", action="append", help="request, cancel, compensate or status; default all")
    found["stop"].add_argument("--reason", default="")
    found["lift"].add_argument("--rate", type=int, required=True, help="held sessions released a minute")


def parser() -> argparse.ArgumentParser:
    """Argument parser of the `stateful-rules` command."""
    root = argparse.ArgumentParser(prog="stateful-rules", description=__doc__)
    commands = root.add_subparsers(dest="command", required=True)
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--catalog", required=True, help="module:attribute of the Catalog")
    for name in ("build", "lint", "graph", "simulate", "scenarios"):
        command = commands.add_parser(name, parents=[common])
        command.add_argument("--rules", type=Path, required=True)
    _check_options(*(commands.choices[name] for name in ("build", "lint", "scenarios")))
    commands.choices["graph"].add_argument("--check", action="store_true", help="fail when stale")
    commands.choices["simulate"].add_argument("--events", type=Path, required=True, help="JSON list of events")
    remote = argparse.ArgumentParser(add_help=False, parents=[common])
    remote.add_argument("--address", default="localhost:7233")
    remote.add_argument("--namespace", default="default")
    remote.add_argument("--task-queue", default="stateful-rules")
    _operations_options(commands, remote)
    every = ("sessions", "stuck", "reconcile", "replay")
    for name in ("send", "show", "explain", *every, *_OPERATOR):
        command = commands.add_parser(name, parents=[remote])
        if name not in every:
            command.add_argument("session")
        if name == "send":
            command.add_argument("name")
            command.add_argument("value", help="JSON")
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
    if args.command == "build":
        return run_build(args)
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
