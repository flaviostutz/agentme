"""Fingerprints of what decides the outputs of an evaluation: rules, catalog and library code.

`build` records them in `manifest.json`. A runtime that keeps state, such as temposaga, adds its own parts.
Every library file is listed here: a test fails when one is in no list.
"""

import hashlib
import json
from collections.abc import Callable, Iterable
from functools import cache
from pathlib import Path

LIBRARY = Path(__file__).parent

# decide what an evaluation returns
EVALUATION_FILES = (
    "adapters/connectors/rego/child.py",
    "adapters/connectors/rego/engine.py",
    "adapters/connectors/rego/functions.py",
    "adapters/connectors/rego/opa.py",
    "app/evaluation/evaluate.py",
    "app/evaluation/ports.py",
    "app/facts/catalog.py",
    "app/facts/naming.py",
)
# building, checking and documenting: a change here does not change any answer
OTHER_FILES = (
    "__init__.py",
    "adapters/__init__.py",
    "adapters/cli/__init__.py",
    "adapters/cli/__main__.py",
    "adapters/connectors/__init__.py",
    "adapters/connectors/rego/__init__.py",
    "adapters/connectors/rego/access.py",
    "adapters/connectors/rego/analyze.py",
    "adapters/connectors/rego/reference.py",
    "app/__init__.py",
    "app/evaluation/__init__.py",
    "app/evaluation/coverage.py",
    "app/facts/__init__.py",
    "app/graph/__init__.py",
    "app/graph/conflicts.py",
    "app/graph/consistency.py",
    "app/graph/export.py",
    "app/graph/lint.py",
    "app/graph/model.py",
    "app/graph/schema.py",
    "app/graph/standards.py",
    "app/graph/walk.py",
    "compat.py",
    "ruleset.py",
    "tooling.py",
)
_APP_SKIPPED_FOLDERS = ("adapters", "__pycache__")


def digest(parts: Iterable[tuple[str, bytes]]) -> str:
    """Fingerprint of named contents."""
    found = hashlib.sha256()
    for name, content in parts:
        for piece in (name.encode(), content):  # lengths keep one file from passing as two
            found.update(len(piece).to_bytes(8, "big"))
            found.update(piece)
    return found.hexdigest()[:16]


@cache
def library_digest() -> str:
    """Fingerprint of the library code that evaluations depend on."""
    return digest((name, (LIBRARY / name).read_bytes()) for name in EVALUATION_FILES)


def app_files(app_dir: Path) -> list[Path]:
    """Files of an application that are part of its build.

    Left out: adapters (they can be fixed under the same build), generated files, `manifest.json`,
    Python caches, and hidden and editor backup files.
    """

    def counts(path: Path) -> bool:
        parts = path.relative_to(app_dir).parts
        if any(part.startswith(".") for part in parts) or any(part in _APP_SKIPPED_FOLDERS for part in parts[:-1]):
            return False
        return parts != ("manifest.json",) and path.suffix != ".pyc" and not path.name.endswith("~")

    return sorted(path for path in app_dir.rglob("*") if path.is_file() and counts(path))


def app_digest(app_dir: Path, depends_on: dict[str, list[str]], counted: Callable[[bytes], bytes] | None = None) -> str:
    """Fingerprint of an application folder and of the task order `build` derived from it.

    counted: the part of a Python file that counts; all of it by default.
    """
    files = (
        (
            path.relative_to(app_dir).as_posix(),
            counted(path.read_bytes()) if counted and path.suffix == ".py" else path.read_bytes(),
        )
        for path in app_files(app_dir)
    )
    derived = ("", json.dumps(depends_on, sort_keys=True).encode())
    return digest([*files, derived])


def build_of(app: str, catalog: str, library: str, engine: str) -> str:
    """One build from its four parts."""
    parts = {"app": app, "catalog": catalog, "library": library, "engine": engine}
    return digest((name, part.encode()) for name, part in parts.items())
