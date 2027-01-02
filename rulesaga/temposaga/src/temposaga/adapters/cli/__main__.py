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

from regosaga import DEFAULT_ENGINE, ENGINES, Data, load_data, read_manifest, write_graph
from temposaga import compat, tooling
from temposaga.adapters.connectors.rules import RegoEngine
from temposaga.adapters.temporal.activities import queues_of
from temposaga.adapters.temporal.config import STANDARD_QUEUES, TempoConfig
from temposaga.adapters.temporal.operations import Operations
from temposaga.adapters.temporal.runtime import Sessions
from temposaga.app.evaluation import monitor
from temposaga.app.evaluation.processor import Processor, new_state
from temposaga.app.evaluation.simulate import simulate
from temposaga.app.facts.catalog import Catalog
from temposaga.app.operations import views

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


def data_of(rules: Path, spec: str) -> Data:
    """The data files of the rules, with what `module:attribute` gives replacing whole facts."""
    module, _, attribute = spec.partition(":")
    sys.path.insert(0, str(Path.cwd()))
    return load_data(rules, getattr(importlib.import_module(module), attribute or "DATA") if spec else {})


def _report(errors: list[str]) -> int:
    for error in errors:
        print(error, file=sys.stderr)
    print(f"{len(errors)} problem(s)")
    return 1 if errors else 0


async def _summaries(sessions: Sessions, catalog: Catalog, now: int) -> list[dict[str, Any]]:
    """Summary of every running session. It asks each one, so it needs their workers."""

    def view(state: dict[str, Any]) -> dict[str, Any]:
        try:
            return monitor.summary(state, catalog, now)
        except KeyError as error:  # one session must not hide all others; it counts as frozen and not checked
            problem = f"cannot be read with this catalog: {error}"
            empty = monitor.summary({**new_state("s"), "goal": state["goal"]}, catalog, now)
            return {**empty, "stuck": [problem]}

    return await sessions.read(view)


async def _reconcile(sessions: Sessions, catalog: Catalog, args: argparse.Namespace, now: int) -> dict[str, Any]:
    asked = await sessions.check_all()
    await asyncio.sleep(args.wait)
    result: dict[str, Any] = {"asked": asked}
    if args.connectors:
        since = now - int(args.since * 3600)
        result["compared"] = await sessions.compare(load_connectors(args.connectors), catalog, since)
        await asyncio.sleep(args.wait)
    found = await _summaries(sessions, catalog, int(time.time()))
    waiting = [{"session_id": s["session_id"], "unchecked": s["unchecked"]} for s in found if s["unchecked"]]
    return {**result, "not_frozen": sum(1 for s in found if not s["frozen"]), "unchecked": waiting}


def run_build(args: argparse.Namespace) -> int:
    """Write manifest.json."""
    connectors = load_connectors(args.connectors) if args.connectors else None
    catalog = load_catalog(args.catalog)
    return _report(tooling.build(args.rules, catalog, connectors, data_of(args.rules, args.data), args.engine))


def run_lint(args: argparse.Namespace) -> int:
    """Check rules, catalog, connectors, that the build is up to date; writes nothing."""
    connectors = load_connectors(args.connectors) if args.connectors else None
    catalog = load_catalog(args.catalog)
    for name in sorted(set(queues_of(catalog)) - set(STANDARD_QUEUES)):
        print(
            f"warning: task queue {name!r} is not a standard one: check it and that workers serve it", file=sys.stderr
        )
    return _report(tooling.lint(args.rules, catalog, connectors, data_of(args.rules, args.data), args.engine))


def run_build_id(args: argparse.Namespace) -> int:
    """Print the Build IDs of this application and library, with the parts of the session one.

    It reads only what a worker reads, so it runs inside an image: compare the IDs of a hotfix
    image with those of the workers it replaces.
    """
    catalog = load_catalog(args.catalog)
    path = args.rules / "manifest.json"
    manifest = read_manifest(args.rules) if path.exists() else {}
    parts = {
        "app": compat.session_app_digest(args.rules, manifest.get("depends_on", {})),
        "catalog": catalog.digest(),
        "library": compat.library_digest(),
    }
    build = compat.build_of(**parts, engine=manifest.get("engine", DEFAULT_ENGINE))
    print(json.dumps({"build": build, **parts, "control": compat.control_digest()}, indent=1))
    if manifest.get("build") != build:
        print("manifest.json is out of date: run `temposaga build`", file=sys.stderr)
        return 1
    return 0


def run_graph(args: argparse.Namespace) -> int:
    """Write the graph and diagrams of the application to a temporary folder and print where."""
    print(write_graph(args.rules, load_catalog(args.catalog)))
    return 0


def run_scenarios(args: argparse.Namespace) -> int:
    """Run every business scenario under the tests folder, with rule coverage and both engines."""
    catalog = load_catalog(args.catalog)
    data = data_of(args.rules, args.data)
    count, errors = tooling.scenarios(args.rules, catalog, tests=args.tests, data=data, engine_name=args.engine)
    for error in errors:
        print(error, file=sys.stderr)
    print(f"{count} scenario(s), {len(errors)} problem(s)")
    return 1 if errors else 0


def run_simulate(args: argparse.Namespace) -> int:
    """Print what the rules do with a scenario file; nothing external is called."""
    catalog = load_catalog(args.catalog)
    processor = Processor(catalog, RegoEngine(args.rules, data=data_of(args.rules, args.data), engine=args.engine))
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
    config = TempoConfig(app=args.app)
    sessions = Sessions(client, config)
    catalog = load_catalog(args.catalog)
    now = int(time.time())
    # no command here shows what a session waits for, which is all `inputs` is for
    operations = Operations(client, catalog, config, inputs=())
    actor = os.environ.get("USER", "cli")
    result: Any
    if args.command == "send":
        result = await operations.send_input(args.session, args.name, json.loads(args.value))
    elif args.command in _OPERATOR:
        given = {"instance": args.instance, "evidence": args.evidence}
        result = await operations.act(args.session, args.command, actor=actor, **given)
    elif args.command in (*_CRISIS, "history"):
        result = await _crisis(operations, args, actor)
    elif args.command == "reconcile":
        result = await _reconcile(sessions, catalog, args, now)
    elif args.command == "replay":
        result = await sessions.replay(json.loads(args.events.read_text()))
    elif args.command == "show":
        state, missing = await sessions.state(args.session), {}
        result = {
            "build": await sessions.build_id_of(args.session),
            "summary": views.readable(missing, "summary", lambda: monitor.summary(state, catalog, now)),
            "facts": views.readable(missing, "facts", lambda: monitor.facts_of(state, catalog)),
            "sources": views.readable(missing, "sources", lambda: monitor.sources_of(state)),
            "missing": missing,
        }
    else:
        result = await operations.explain(args.session, args.instance)
    print(json.dumps(result, indent=1))
    return 0


def _check_options(
    build: argparse.ArgumentParser, check: argparse.ArgumentParser, scenarios: argparse.ArgumentParser
) -> None:
    for command in (build, check):
        command.add_argument("--connectors", default="", help="module:attribute, to check where each connector lives")
    scenarios.add_argument("--tests", type=Path, help="default <rules>/../tests/<rules name>")


def _rules_options(*commands: argparse.ArgumentParser) -> None:
    """Options of the commands that run the rules."""
    for command in commands:
        command.add_argument("--data", default="", help="module:attribute of data over the files")
        command.add_argument("--engine", choices=ENGINES, default=DEFAULT_ENGINE, help="runs the rules")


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
        found[name].add_argument("--op", action="append", help="submit, cancel, compensate or poll; default all")
    found["stop"].add_argument("--reason", default="")
    found["lift"].add_argument("--rate", type=int, required=True, help="held sessions released a minute")


def parser() -> argparse.ArgumentParser:
    """Argument parser of the `temposaga` command."""
    root = argparse.ArgumentParser(prog="temposaga", description=__doc__)
    commands = root.add_subparsers(dest="command", required=True)
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--catalog", required=True, help="module:attribute of the Catalog")
    for name in ("build", "lint", "graph", "build-id", "simulate", "scenarios"):
        command = commands.add_parser(name, parents=[common])
        command.add_argument("--rules", type=Path, required=True)
    _check_options(*(commands.choices[name] for name in ("build", "lint", "scenarios")))
    _rules_options(*(commands.choices[name] for name in ("build", "lint", "scenarios", "simulate")))
    commands.choices["simulate"].add_argument("--events", type=Path, required=True, help="JSON list of events")
    remote = argparse.ArgumentParser(add_help=False, parents=[common])
    remote.add_argument("--address", default="localhost:7233")
    remote.add_argument("--namespace", default="default")
    remote.add_argument("--app", required=True, help="application name of the TempoConfig")
    _operations_options(commands, remote)
    every = ("reconcile", "replay")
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
    local = {
        "build": run_build,
        "lint": run_lint,
        "graph": run_graph,
        "build-id": run_build_id,
        "simulate": run_simulate,
        "scenarios": run_scenarios,
    }
    if run := local.get(args.command):
        return run(args)
    return asyncio.run(run_session(args))


if __name__ == "__main__":
    raise SystemExit(main())
