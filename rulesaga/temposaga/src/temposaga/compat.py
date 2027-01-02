"""Fingerprints of everything that decides whether a worker can continue a session started by another one.

The application build, recorded in `manifest.json`, is the Temporal Build ID of the session workers.
It covers the application folder (without adapters), the catalog declarations and the library files
in `SESSION_FILES`. Every library file is listed here: a test fails when one is in no list.
"""

import ast
from functools import cache
from pathlib import Path

from regosaga import app_digest, build_of, digest
from regosaga import library_digest as rules_digest

LIBRARY = Path(__file__).parent

# decide what a session workflow does when its history is replayed, or what a pass makes of its state
SESSION_FILES = (
    "adapters/connectors/rules.py",
    "adapters/temporal/activities.py",
    "adapters/temporal/config.py",
    "adapters/temporal/control.py",
    "adapters/temporal/search.py",
    "adapters/temporal/workflow.py",
    "app/evaluation/bounds.py",
    "app/evaluation/calls.py",
    "app/evaluation/control.py",
    "app/evaluation/data.py",
    "app/evaluation/intake.py",
    "app/evaluation/ledger.py",
    "app/evaluation/loop.py",
    "app/evaluation/processor.py",
    "app/evaluation/rules.py",
    "app/evaluation/sagas.py",
    "app/evaluation/views.py",
    "app/facts/catalog.py",
    "app/facts/metrics.py",
    "app/operations/labels.py",
    "app/saga/contract.py",
    "app/saga/step.py",
    "app/saga/steps.py",
)
# the code of the control workflow, which has its own Build ID
CONTROL_FILES = ("adapters/temporal/control.py",)
# reading, operating, building and testing: a change here reaches open sessions safely
OTHER_FILES = (
    "__init__.py",
    "adapters/__init__.py",
    "adapters/cli/__init__.py",
    "adapters/cli/__main__.py",
    "adapters/connectors/__init__.py",
    "adapters/http/__init__.py",
    "adapters/http/router.py",
    "adapters/temporal/inbound.py",
    "adapters/temporal/__init__.py",
    "adapters/temporal/history.py",
    "adapters/temporal/metrics.py",
    "adapters/temporal/operations.py",
    "adapters/temporal/runtime.py",
    "app/__init__.py",
    "app/evaluation/__init__.py",
    "app/evaluation/compare.py",
    "app/evaluation/metrics.py",
    "app/evaluation/monitor.py",
    "app/evaluation/simulate.py",
    "app/facts/__init__.py",
    "app/graph/__init__.py",
    "app/graph/lint.py",
    "app/operations/__init__.py",
    "app/operations/history.py",
    "app/operations/views.py",
    "app/saga/__init__.py",
    "app/saga/invariants.py",
    "compat.py",
    "testing.py",
    "tooling.py",
)
_APP_SKIPPED_FOLDERS = ("adapters", "__pycache__")
# options of `TaskType` that only shape how calls are scheduled: they may change under the same build
_SCHEDULING = ("operations", "task_queue", "resend_after", "resend_backoff", "poll_backoff", "poll_max")
_SETTING_TYPES = ("Operation", "Retry")
# imports of these do not count: using one does not
_QUEUE_NAMES = ("GENERAL", "CPU_BOUND", "MEM_BOUND", "CPU_BOUND_RULES")


@cache
def library_digest() -> str:
    """Fingerprint of the code of both libraries that sessions depend on."""
    own = digest((name, (LIBRARY / name).read_bytes()) for name in SESSION_FILES)
    return digest([("regosaga", rules_digest().encode()), ("temposaga", own.encode())])


@cache
def control_digest() -> str:
    """Build ID of the control worker."""
    return digest((name, (LIBRARY / name).read_bytes()) for name in CONTROL_FILES)


def _name(node: ast.expr) -> str:
    return node.id if isinstance(node, ast.Name) else node.attr if isinstance(node, ast.Attribute) else ""


def _literal(node: ast.expr | None) -> bool:
    """A value written out in full, so that leaving it out of the build cannot hide any logic."""
    match node:
        case ast.Constant() | ast.Name(id="GENERAL" | "CPU_BOUND" | "MEM_BOUND" | "CPU_BOUND_RULES"):
            return True  # the queue names of the library are as good as written out
        case ast.UnaryOp(op=ast.USub(), operand=operand):
            return _literal(operand)
        case ast.Tuple(elts=items) | ast.List(elts=items):
            return all(map(_literal, items))
        case ast.Dict(keys=keys, values=values):
            return all(map(_literal, keys)) and all(map(_literal, values))
        case ast.Call(func=func, args=args, keywords=keywords):
            return _name(func) in _SETTING_TYPES and all(map(_literal, [*args, *(k.value for k in keywords)]))
        case _:
            return False


def _rendered(source: str, node: ast.AST) -> str | None:
    """A `TaskType` call or an import of its setting types without what does not count; None to keep as is."""
    if isinstance(node, ast.Call) and _name(node.func) == "TaskType":
        kept = [k for k in node.keywords if k.arg not in _SCHEDULING or not _literal(k.value)]
        parts = [ast.get_source_segment(source, part) or "" for part in [*node.args, *kept]]
        return f"TaskType({', '.join(parts)})"
    if isinstance(node, ast.ImportFrom) and node.module == "temposaga.app.facts.catalog":
        names = sorted(f"{a.name} as {a.asname}" if a.asname else a.name for a in node.names)
        return f"from {node.module} import {', '.join(n for n in names if n not in (*_SETTING_TYPES, *_QUEUE_NAMES))}"
    return None


def counted_source(content: bytes) -> bytes:
    """The part of a Python file that decides what a build does.

    Scheduling settings of `TaskType` given as literal values are left out, so that adding, changing or
    removing them keeps the build.
    """
    try:
        source = content.decode()
        tree = ast.parse(source)
    except (UnicodeDecodeError, SyntaxError, ValueError):
        return content
    starts = [0]
    for line in source.encode().splitlines(keepends=True):
        starts.append(starts[-1] + len(line))
    result = bytearray(source.encode())
    nodes = (node for node in ast.walk(tree) if isinstance(node, ast.expr | ast.stmt))
    found = [(node, text) for node in nodes if (text := _rendered(source, node)) is not None]
    for node, text in sorted(found, key=lambda item: (item[0].lineno, item[0].col_offset), reverse=True):
        start = starts[node.lineno - 1] + node.col_offset
        end = starts[(node.end_lineno or node.lineno) - 1] + (node.end_col_offset or 0)
        result[start:end] = text.encode()
    return bytes(result)


def session_app_digest(app_dir: Path, depends_on: dict[str, list[str]]) -> str:
    """Fingerprint of an application folder, without the scheduling settings of its tasks."""
    return app_digest(app_dir, depends_on, counted_source)


__all__ = [
    "CONTROL_FILES",
    "LIBRARY",
    "OTHER_FILES",
    "SESSION_FILES",
    "build_of",
    "control_digest",
    "counted_source",
    "library_digest",
    "session_app_digest",
]
