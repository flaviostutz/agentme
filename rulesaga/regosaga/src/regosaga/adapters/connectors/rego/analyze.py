"""Extract what each rule reads and writes from the OPA syntax tree (`opa parse`)."""

import json
import shutil
import subprocess
import tempfile
from collections.abc import Iterator
from itertools import pairwise
from pathlib import Path
from typing import Any

from regosaga.adapters.connectors.rego.access import Package, written
from regosaga.adapters.connectors.rego.engine import rule_files
from regosaga.adapters.connectors.rego.functions import NAMESPACE, stand_in
from regosaga.app.facts.naming import DOCUMENT_TYPES, name_of
from regosaga.app.graph.model import Read, Rule, SourceFile

FORBIDDEN = ("time.now_ns", "http.send", "rand.intn", "uuid.rfc4122", "opa.runtime")


def opa_binary() -> str:
    opa = shutil.which("opa")
    if opa is None:
        msg = "the opa binary is required for lint"
        raise RuntimeError(msg)
    return opa


def parse(path: Path) -> dict[str, Any]:
    """Syntax tree of one Rego file."""
    opa = opa_binary()
    done = subprocess.run(  # noqa: S603 - fixed arguments, no shell
        [opa, "parse", "--format", "json", "--json-include", "locations", str(path)],
        capture_output=True,
        text=True,
        check=False,
    )
    if done.returncode != 0:
        msg = f"{path}: {done.stderr.strip()}"
        raise RuntimeError(msg)
    return json.loads(done.stdout)


def _walk(node: Any, *, negated: bool = False) -> Iterator[tuple[dict[str, Any], bool]]:
    if isinstance(node, dict):
        negated = negated or bool(node.get("negated"))
        yield node, negated
        for child in node.values():
            yield from _walk(child, negated=negated)
    elif isinstance(node, list):
        for child in node:
            yield from _walk(child, negated=negated)


def _dotted(ref: list[dict[str, Any]]) -> str:
    return ".".join(str(t["value"]) for t in ref if t["type"] in ("var", "string"))


_NO_CLOCK = "there is no clock in rules: take the date as a business input, or start a timer"
_OLD_PATHS = {
    "facts": "input.facts is gone: read input.<aggregate>.<name> or input.<type>.<aggregate>.<name>",
    "system": _NO_CLOCK,
    "input": "inputs are read as input.<aggregate>.<name>",
    "data": "data is read as data.<aggregate>.<name>",
}


def _fact_read(ref: list[dict[str, Any]]) -> tuple[str | None, str]:
    """(fact a ref reads, what is wrong with it); both empty for a ref that reads no fact."""
    root = ref[0].get("value")
    if root not in ("input", "data"):
        return None, ""
    parts = tuple(part["value"] if part["type"] == "string" else None for part in ref[1:])
    first = parts[0] if parts else None
    if root == "data" and first == NAMESPACE:
        return None, f"import data.{NAMESPACE} and call {NAMESPACE}.<name>"
    if root == "input" and first in _OLD_PATHS:
        return None, _OLD_PATHS[str(first)]
    if root == "data" and first in ("rules", "lib"):
        return None, "data.lib was removed: read facts by their path" if first == "lib" else ""
    if first is None or (root == "data" and first in DOCUMENT_TYPES):
        return None, "dynamic"
    name = name_of(("data", *parts) if root == "data" else parts)
    return name, "" if name else "dynamic"


def _import_errors(tree: dict[str, Any]) -> list[str]:
    """An imported fact would be read under a name the lint does not follow.

    `import data.system` is the one exception: it names the functions of the library, and no fact.
    """
    errors = []
    for entry in tree.get("imports", []):
        path, alias = _dotted(entry["path"]["value"]), entry.get("alias")
        if path == f"data.{NAMESPACE}":
            if alias:
                errors.append(f"import {path} as {alias}: import it without an alias")
        elif path.split(".")[0] in ("input", "data"):
            errors.append(f"import {path}: read facts by their full path")
    return errors


def _object(term: dict[str, Any] | None) -> dict[str, Any]:
    if not term or term["type"] != "object":
        return {}
    return {k["value"]: v for k, v in term["value"] if k["type"] == "string"}


def _literal(term: dict[str, Any] | None) -> str | None:
    return term["value"] if term and term["type"] == "string" else None


def _gives(output: dict[str, Any], source: Package, env: dict[str, Any]) -> str | None:
    term = output.get("value") or output.get("params")
    if term is None:
        return ""
    found = source.canonical(term, env)
    return None if found is None else json.dumps(found)


def _title_placed(node: dict[str, Any], lines: list[str]) -> bool:
    """Whether the METADATA block of a rule has `title` right before `description`."""
    notes = node.get("annotations") or []
    if not notes or "title" not in notes[0]:
        return True  # there is nothing to place; a missing title is reported as such
    block = lines[notes[0]["location"]["row"] - 1 : node["head"]["location"]["row"] - 1]
    stripped = [line.lstrip("# ") for line in block]
    return any(one.startswith("title:") and two.startswith("description:") for one, two in pairwise(stripped))


def _rule(package: str, node: dict[str, Any], helpers: set[str], source: Package, file: str) -> Rule:
    head = node["head"]
    kind = head.get("name") or _dotted(head.get("ref", []))
    output = _object(head.get("key"))
    reads: list[Read] = []
    calls: list[str] = []
    builtins: list[str] = []
    dynamic = False
    output_rule = kind in ("emit", "task")
    env = source.env_of(node) if output_rule else {}
    bad_paths: list[str] = []
    parts = {"head": head, "body": node.get("body", []), "else": node.get("else")}
    ref_heads = {id(term["value"][0]) for term, _ in _walk(parts) if term.get("type") == "ref"}
    for term, negated in _walk(parts):
        if term.get("type") == "var" and term["value"] in helpers and term["value"] != kind:
            calls.append(f"{term['value']}!" if negated else str(term["value"]))
        if term.get("type") == "var" and term["value"] in ("input", "data") and id(term) not in ref_heads:
            dynamic = True  # the whole document: what is read of it cannot be told
        if "domain" in term and "body" in term:  # regopy answers `every` wrongly inside functions
            builtins.append("every")
        if term.get("type") != "ref":
            continue
        ref = term["value"]
        if _dotted(ref) in FORBIDDEN:
            builtins.append(_dotted(ref))
        name, problem = _fact_read(ref)
        if problem == "dynamic":
            dynamic = True
        elif problem:
            bad_paths.append(problem)
        elif name:
            reads.append(Read(name, negated))
    return Rule(
        package=package,
        kind=kind if kind in ("emit", "task") else "helper",
        name=kind,
        writes=_literal(output.get("name")),
        rule_id=_literal(output.get("rule")),
        reads=reads,
        calls=calls,
        builtins=builtins,
        dynamic=dynamic,
        file=file,
        # without its place in the file, which would make the text look changed when a line moves
        doc={key: value for key, value in next(iter(node.get("annotations", [])), {}).items() if key != "location"},
        logic=source.fingerprint(node) if output_rule else "",
        accesses=source.accesses(node) if output_rule else [],
        written=written(output, source, env) if output_rule else {},
        keys=tuple(sorted(output)),
        requires=source.requirements(node, env) if output_rule else [],
        gives=_gives(output, source, env) if output_rule else None,
        bad_paths=sorted(set(bad_paths)),
    )


def analyze(rules_dir: Path) -> list[Rule]:
    """All rules of a ruleset."""
    rules: list[Rule] = []
    for path in rule_files(rules_dir):
        tree = parse(path)
        package = ".".join(str(t["value"]) for t in tree["package"]["path"][1:])
        nodes = tree.get("rules", [])
        helpers = {n["head"].get("name", "") for n in nodes} - {"emit", "task"}
        source, file = Package(nodes), path.relative_to(rules_dir).as_posix()
        lines = path.read_text().splitlines()
        imported = _import_errors(tree)
        for node in nodes:
            rule = _rule(package, node, helpers, source, file)
            rule.at = f"{path.as_posix()}:{node['head']['location']['row']}"
            rule.title_placed = _title_placed(node, lines)
            rule.bad_paths, imported = [*rule.bad_paths, *imported], []
            rules.append(rule)
    return rules


def sources(rules_dir: Path) -> list[SourceFile]:
    """Every rules file with its overview and size."""
    found = []
    for path in rule_files(rules_dir):
        tree = parse(path)
        package = ".".join(str(t["value"]) for t in tree["package"]["path"][1:])
        overview = next((a for a in tree.get("annotations", []) if a.get("scope") == "package"), {})
        name = path.relative_to(rules_dir).as_posix()
        found.append(SourceFile(name, package, overview.get("description", ""), len(path.read_text().split())))
    return found


def type_errors(rules_dir: Path, schema: str) -> list[str]:
    """What `opa check` finds with the facts schema. It does not look inside keyed maps."""
    with tempfile.TemporaryDirectory() as folder:
        file = Path(folder) / "facts.schema.json"
        file.write_text(schema)
        declared = Path(folder) / "system.rego"
        declared.write_text(stand_in())
        done = subprocess.run(  # noqa: S603 - fixed arguments, no shell
            [opa_binary(), "check", "--schema", str(file), *map(str, rule_files(rules_dir)), str(declared)],
            capture_output=True,
            text=True,
            check=False,
        )
    return [f"opa check: {done.stderr.strip() or done.stdout.strip()}"] if done.returncode else []
