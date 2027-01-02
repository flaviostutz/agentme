"""Which fact attributes each rule touches, read from the OPA syntax tree."""

import hashlib
import json
from collections.abc import Callable, Iterator
from typing import Any

from regosaga.app.graph.model import Access, Condition

_COMPARISONS = ("eq", "equal", "neq", "gt", "gte", "lt", "lte", "assign")
_LITERALS = ("string", "number", "boolean", "null")
_NOISE = ("location", "annotations")
_SIDES = 2
_OPERATORS = {
    "equal": "eq",
    "eq": "eq",
    "assign": "eq",
    "neq": "neq",
    "gt": "gt",
    "gte": "gte",
    "lt": "lt",
    "lte": "lte",
}
_MIRRORED = {"eq": "eq", "neq": "neq", "gt": "lt", "gte": "lte", "lt": "gt", "lte": "gte"}

Path_ = tuple[str | None, ...]


def _resolve(term: dict[str, Any], env: dict[str, Path_]) -> Path_ | None:
    """The fact path a term stands for: below `input`, or `data.<aggregate>...`."""
    if term.get("type") == "var":
        return env.get(term["value"])
    if term.get("type") != "ref":
        return None
    head, *rest = term["value"]
    if head.get("value") == "input":
        if not rest:
            return None
        base = ()
    elif head.get("value") == "data":
        if not rest or rest[0].get("value") in ("rules", "lib"):
            return None
        base = ("data",)
    elif head.get("value") in env:
        base = env[head["value"]]
    else:
        return None
    return (*base, *(part["value"] if part["type"] == "string" else None for part in rest))


def _expressions(node: Any) -> Iterator[tuple[dict[str, Any], list[dict[str, Any]]]]:
    """Every (operator, arguments) call, in bodies and nested in terms."""
    if isinstance(node, dict):
        terms = node.get("terms") if "terms" in node else node.get("value") if node.get("type") == "call" else None
        if isinstance(terms, list) and terms:
            yield terms[0], terms[1:]
        for child in node.values():
            yield from _expressions(child)
    elif isinstance(node, list):
        for child in node:
            yield from _expressions(child)


def _refs(node: Any) -> Iterator[dict[str, Any]]:
    if isinstance(node, dict):
        if node.get("type") == "ref":
            yield node
        for child in node.values():
            yield from _refs(child)
    elif isinstance(node, list):
        for child in node:
            yield from _refs(child)


def _needed(node: Any, env: dict[str, Path_]) -> Iterator[Path_]:
    """Fact paths that must exist; a comprehension may be empty, so nothing inside one counts."""
    if isinstance(node, dict):
        if str(node.get("type", "")).endswith("comprehension"):
            return
        if node.get("type") in ("ref", "var") and (path := _resolve(node, env)):
            yield path
        for child in node.values():
            yield from _needed(child, env)
    elif isinstance(node, list):
        for child in node:
            yield from _needed(child, env)


def _bind(operator: str, args: list[dict[str, Any]], env: dict[str, Path_]) -> None:
    """Remember a local name given to a fact."""
    named = operator in ("assign", "eq") and len(args) == _SIDES and args[0].get("type") == "var"
    if named and (path := _resolve(args[1], env)) is not None:
        env[args[0]["value"]] = path


def _operator(term: dict[str, Any]) -> str:
    return ".".join(str(part["value"]) for part in term["value"]) if term.get("type") == "ref" else ""


class Package:
    """The helpers, functions and constants one rules file can use."""

    def __init__(self, nodes: list[dict[str, Any]]) -> None:
        self.named: dict[str, list[dict[str, Any]]] = {}
        for node in nodes:
            name = node["head"].get("name", "")
            if name and name not in ("emit", "task"):
                self.named.setdefault(name, []).append(node)
        self.aliases: dict[str, Path_] = {}
        self.constants: dict[str, tuple[str, Any]] = {}
        for name, found in self.named.items():
            value = found[0]["head"].get("value")
            if len(found) != 1 or value is None or found[0]["head"].get("args"):
                continue
            if value["type"] in _LITERALS:
                self.constants[name] = (value["type"], value.get("value"))
            elif (path := _resolve(value, self.aliases)) is not None:
                self.aliases[name] = path

    def env_of(self, node: dict[str, Any], env: dict[str, Path_] | None = None) -> dict[str, Path_]:
        """The names a rule gives to facts."""
        env = {**self.aliases, **(env or {})}
        for operator, args in _expressions({"body": node.get("body", [])}):
            _bind(_operator(operator), args, env)
        return env

    def accesses(self, node: dict[str, Any], env: dict[str, Path_] | None = None, seen: tuple = ()) -> list[Access]:
        """Paths a rule reads, following local aliases and functions it passes facts to."""
        env = self.env_of(node, env)
        parts = {"head": node["head"], "body": node.get("body", []), "else": node.get("else")}
        expressions = list(_expressions(parts))
        found = [Access(path) for ref in _refs(parts) if (path := _resolve(ref, env))]
        for operator, args in expressions:
            name = _operator(operator)
            if name in _COMPARISONS and len(args) == _SIDES:
                found += self._compared(args, env)
            elif name in self.named and name not in seen:
                found += self._called(name, args, env, seen)
        return found

    def _compared(self, args: list[dict[str, Any]], env: dict[str, Path_]) -> list[Access]:
        """Paths compared with a literal or a constant."""
        found = []
        for one, other in (args, args[::-1]):
            literal = self.constants.get(other.get("value")) if other.get("type") == "var" else None
            if other.get("type") in _LITERALS:
                literal = (other["type"], other.get("value"))
            if literal and (path := _resolve(one, env)):
                found.append(Access(path, literal))
        return found

    def _called(self, name: str, args: list[dict[str, Any]], env: dict[str, Path_], seen: tuple) -> list[Access]:
        """What a function reads of the facts passed to it."""
        found = []
        for function in self.named[name]:
            params = function["head"].get("args") or []
            bound = {
                param["value"]: path
                for param, arg in zip(params, args, strict=False)
                if param.get("type") == "var" and (path := _resolve(arg, env)) is not None
            }
            found += self.accesses(function, bound, (*seen, name))
        return found

    def _literal(self, term: dict[str, Any]) -> tuple[str, Any] | None:
        if term.get("type") in _LITERALS:
            return term["type"], term.get("value")
        return self.constants.get(term["value"]) if term.get("type") == "var" else None

    def requirements(self, node: dict[str, Any], env: dict[str, Path_]) -> list[Condition]:
        """Conditions that all hold when the rule fires. Only what the rule itself states counts."""
        found = [Condition(path, "present") for path in _needed(node["head"], env)]
        for expression in node.get("body", []):
            if "with" in expression:
                continue
            terms = expression["terms"]
            if expression.get("negated"):
                if isinstance(terms, dict) and (path := _resolve(terms, env)):
                    found.append(Condition(path, "absent"))
                continue
            found += [Condition(path, "present") for path in _needed(terms, env)]
            if not isinstance(terms, list) or len(terms) != _SIDES + 1:
                continue
            operator, args = _OPERATORS.get(_operator(terms[0])), terms[1:]
            for (one, other), name in zip((args, args[::-1]), (operator, _MIRRORED.get(operator or "")), strict=True):
                if name and (literal := self._literal(other)) and (path := _resolve(one, env)):
                    found.append(Condition(path, name, literal))
        return found

    def canonical(self, term: dict[str, Any], env: dict[str, Path_]) -> Any:
        """A form of a term that is equal for equal values; None when it cannot be told."""
        if literal := self._literal(term):
            return list(literal)
        if path := _resolve(term, env):
            return ["path", *path]
        if term.get("type") == "object":
            pairs = [(self.canonical(key, env), self.canonical(value, env)) for key, value in term["value"]]
            known = all(key is not None and value is not None for key, value in pairs)
            return ["object", *sorted(pairs, key=json.dumps)] if known else None
        if term.get("type") == "array":
            items = [self.canonical(item, env) for item in term["value"]]
            return None if None in items else ["array", *items]
        return None

    def fingerprint(self, node: dict[str, Any]) -> str:
        """Changes when the rule, or a helper or constant it uses, changes; comments do not count."""
        used: dict[str, list[dict[str, Any]]] = {}

        def follow(part: Any) -> None:
            if isinstance(part, dict):
                name = part.get("value")
                if part.get("type") == "var" and isinstance(name, str) and name in self.named and name not in used:
                    used[name] = self.named[name]
                    follow(used[name])
                for child in part.values():
                    follow(child)
            elif isinstance(part, list):
                for child in part:
                    follow(child)

        def clean(part: Any) -> Any:
            if isinstance(part, dict):
                return {key: clean(value) for key, value in part.items() if key not in _NOISE}
            return [clean(child) for child in part] if isinstance(part, list) else part

        follow(node)
        text = json.dumps(clean([node, dict(sorted(used.items()))]), sort_keys=True)
        return hashlib.sha256(text.encode()).hexdigest()[:16]


def _joined(call: list[dict[str, Any]], origin: Callable[[dict[str, Any]], Any]) -> tuple[str, Any] | None:
    """`concat(":", [a, b])` as far as it can be told; other calls cannot."""
    function, arguments = call[0], call[1:]
    named = [part.get("value") for part in function.get("value", [])]
    if named != ["concat"] or len(arguments) != _SIDES or arguments[0].get("value") != ":":
        return None
    parts = arguments[1]["value"] if arguments[1]["type"] == "array" else []
    found = [origin(part) for part in parts]
    if len(found) != _SIDES or not found[0] or found[0][0] != "string":
        return None
    if found[1] and found[1][0] == "string":
        return "string", f"{found[0][1]}:{found[1][1]}"
    return "prefix", found[0][1]


def written(output: dict[str, Any], source: Package, env: dict[str, Path_]) -> dict[str, Any]:
    """Keys of the `params` and `value` objects a rule produces, and where each value comes from.

    A value is `(literal type, value)`, `("path", fact path)`, `("prefix", text)` for `concat(":", [text, x])`
    with a literal `text`, `("object", {key: value})` for a nested object, whose keys that are no literal text
    are gathered under "", or None when it cannot be told.
    """

    def origin(term: dict[str, Any]) -> tuple[str, Any] | None:
        if term["type"] in _LITERALS:
            return term["type"], term.get("value")
        if term["type"] == "var" and term["value"] in source.constants:
            return source.constants[term["value"]]
        if term["type"] == "call":
            return _joined(term["value"], origin)
        if term["type"] == "object":
            pairs = term["value"]
            return "object", {key["value"] if key["type"] == "string" else "": origin(value) for key, value in pairs}
        path = _resolve(term, env)
        return ("path", path) if path else None

    found: dict[str, Any] = {}
    for field in ("params", "value"):
        term = output.get(field)
        if term and term["type"] == "object":
            found[field] = {key["value"]: origin(value) for key, value in term["value"] if key["type"] == "string"}
    return found
