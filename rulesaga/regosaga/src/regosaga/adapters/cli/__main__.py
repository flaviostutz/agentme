"""Command line of the rules module: lint, build, graph, scenarios and evaluate."""

import argparse
import importlib
import json
import sys
from pathlib import Path
from typing import Any

from regosaga.adapters.connectors.rego.engine import DEFAULT_ENGINE, ENGINES
from regosaga.app.evaluation.evaluate import MAX_ROUNDS
from regosaga.app.evaluation.ports import EvaluationError
from regosaga.app.facts.catalog import Catalog
from regosaga.app.facts.naming import InvalidFactError
from regosaga.ruleset import Data, Ruleset, load_data
from regosaga.tooling import build, lint, scenarios, write_graph


def _imported(spec: str, default: str) -> Any:
    module, _, attribute = spec.partition(":")
    sys.path.insert(0, str(Path.cwd()))
    return getattr(importlib.import_module(module), attribute or default)


def load_catalog(spec: str) -> Catalog:
    """Import a catalog given as `module:attribute`."""
    return _imported(spec, "MODELS")


def data_of(rules: Path, spec: str | None) -> Data:
    """The data files of the rules, with what `module:attribute` gives replacing whole facts."""
    return load_data(rules, _imported(spec, "DATA") if spec else {})


def report(errors: list[str]) -> int:
    """Print the problems; 1 when there are any."""
    for error in errors:
        print(error, file=sys.stderr)
    print(f"{len(errors)} problem(s)")
    return 1 if errors else 0


def run_eval(args: argparse.Namespace) -> int:
    """Print what the rules say about the facts of a JSON file."""
    catalog = load_catalog(args.catalog)
    try:
        ruleset = Ruleset(args.rules, catalog, processes=1, data=data_of(args.rules, args.data), engine=args.engine)
        result = ruleset.eval(json.loads(args.facts.read_text()), args.now, args.max_rounds)
    except (EvaluationError, InvalidFactError) as error:
        print(error, file=sys.stderr)
        return 1
    print(json.dumps(result._asdict(), indent=1))
    return 0


def parser() -> argparse.ArgumentParser:
    """Argument parser of the `regosaga` command."""
    root = argparse.ArgumentParser(prog="regosaga", description=__doc__)
    commands = root.add_subparsers(dest="command", required=True)
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--catalog", required=True, help="module:attribute of the Catalog")
    common.add_argument("--rules", type=Path, required=True)
    common.add_argument("--data", help="module:attribute of data that replaces facts of the data files")
    common.add_argument("--engine", choices=ENGINES, default=DEFAULT_ENGINE, help="what runs the rules")
    for name in ("build", "lint", "scenarios", "graph", "eval"):
        commands.add_parser(name, parents=[common])
    commands.choices["scenarios"].add_argument("--tests", type=Path, help="default <rules>/../tests/<rules name>")
    evaluate = commands.choices["eval"]
    evaluate.add_argument("--facts", type=Path, required=True, help="JSON file of facts")
    evaluate.add_argument("--now", type=int, required=True, help="epoch seconds")
    evaluate.add_argument("--max-rounds", type=int, default=MAX_ROUNDS)
    return root


def main(argv: list[str] | None = None) -> int:
    """Run one command."""
    args = parser().parse_args(argv)
    if args.command == "eval":
        return run_eval(args)
    catalog = load_catalog(args.catalog)
    if args.command == "graph":
        print(write_graph(args.rules, catalog))
        return 0
    if args.command == "build":
        return report(build(args.rules, catalog, data_of(args.rules, args.data), args.engine))
    if args.command == "scenarios":
        data = data_of(args.rules, args.data)
        return report(scenarios(args.rules, catalog, tests=args.tests, data=data, engine_name=args.engine))
    return report(lint(args.rules, catalog, data_of(args.rules, args.data), args.engine))


if __name__ == "__main__":
    raise SystemExit(main())
