"""Walking the facts schema along attribute paths."""

from stateful_rules.app.graph.model import Access
from stateful_rules.app.graph.schema import Schema

_KINDS = {"string": "string", "number": ("integer", "number"), "boolean": "boolean", "null": "null"}


def nodes_at(path: tuple[str | None, ...], root: Schema) -> list[Schema]:
    """The schemas a path below `input.facts` can have; empty when nothing can be there."""
    nodes = [root["properties"]["facts"]]
    for part in path:
        nodes = [b for node in nodes if (below := step(node, part)) is not None for b in branches(below, root)]
    return nodes


def branches(node: Schema, root: Schema) -> list[Schema]:
    if "$ref" in node:
        return branches(root["$defs"][node["$ref"].rsplit("/", 1)[1]], root)
    if "anyOf" in node:
        return [found for option in node["anyOf"] if option.get("type") != "null" for found in branches(option, root)]
    return [node]


def step(node: Schema, part: str | None) -> Schema | None:
    """The schema below one path part; `{}` when anything goes and None when nothing can be there."""
    extra = node.get("additionalProperties")
    if part is not None and part in node.get("properties", {}):
        return node["properties"][part]
    if isinstance(extra, dict):
        return extra
    if node.get("type") == "array":
        return node.get("items", {})
    if part is None or (node.get("type") in (None, "object") and extra is not False):
        return {}
    return None


def dotted(path: tuple[str | None, ...]) -> str:
    return ".".join(p or "[id]" for p in path).replace(".[id]", "[id]")


def check_access(access: Access, root: Schema) -> str:
    """Why an attribute access cannot work; empty when it can."""
    nodes = [root["properties"]["facts"]]
    for depth, part in enumerate(access.path):
        following = [found for node in nodes if (found := step(node, part)) is not None]
        if not following:
            path = dotted(access.path[: depth + 1])
            known = sorted({name for node in nodes for name in node.get("properties", {})})
            return f"no attribute {path}" + (f", expected one of {', '.join(known)}" if known else "")
        nodes = [branch for node in following for branch in branches(node, root)]
    if access.literal is None:
        return ""
    kind, value = access.literal
    path = dotted(access.path)
    typed = [n for n in nodes if "type" in n]
    if typed and len(typed) == len(nodes):
        wanted = _KINDS[kind] if isinstance(_KINDS[kind], tuple) else (_KINDS[kind],)
        if not any(n["type"] in wanted for n in typed):
            return f"{path} is {typed[0]['type']}, compared with a {kind}"
    allowed = [v for n in nodes for v in n.get("enum", [n["const"]] if "const" in n else [])]
    if allowed and kind == "string" and value not in allowed:
        return f"{path} is never {value!r}, expected one of {', '.join(map(str, allowed))}"
    return ""
