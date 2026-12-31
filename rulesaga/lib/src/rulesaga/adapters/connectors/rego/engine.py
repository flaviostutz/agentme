"""Rules engine adapter for OPA Rego through regopy."""

import contextlib
import json
import queue
import re
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

from rulesaga.app.evaluation.ports import Evaluation, EvaluationError, time_left
from rulesaga.compat import app_digest, build_of, library_digest

LIB_DIR = Path(__file__).parent / "lib"
PAGE_BYTES = 4096
_PACKAGE = re.compile(r"^package\s+([\w.]+)", re.MULTILINE)


def rule_files(rules_dir: Path) -> list[Path]:
    """Rego files of a ruleset, without OPA tests."""
    return sorted(p for p in rules_dir.rglob("*.rego") if not p.name.endswith("_test.rego"))


def read_manifest(rules_dir: Path) -> dict[str, Any]:
    """`manifest.json` of a ruleset: what the engine needs to run it."""
    return json.loads((rules_dir / "manifest.json").read_text())


def write_manifest(rules_dir: Path, records: dict[str, Any] | None = None) -> None:
    """Record what was built; `records` are the catalog digest and what was derived from the rules."""
    derived = dict(records or {})
    if (catalog := derived.pop("catalog", None)) is not None:
        app = app_digest(rules_dir, derived.get("depends_on", {}))
        derived = {"build": build_of(app, catalog, library_digest()), **derived}
    (rules_dir / "manifest.json").write_text(json.dumps(derived) + "\n")


def load_errors(rules_dir: Path) -> list[str]:
    """Rules files that regopy, the engine used at run time, does not accept."""
    engine = RegoEngine(rules_dir, processes=1, verify=False)
    everything, found = dict(engine.modules), engine.load_error()
    if not found:
        return []
    errors = []
    for path in rule_files(rules_dir):  # name the file at fault
        alone = RegoEngine(rules_dir, processes=1, verify=False)
        kept = [n for n in everything if n == path.as_posix() or Path(n).is_relative_to(LIB_DIR)]
        alone.modules = {name: everything[name] for name in kept}
        if problem := alone.load_error():
            errors.append(f"{path.relative_to(rules_dir)}: regopy cannot run it: {problem}")
    return errors or [f"regopy cannot run the rules: {found}"]


def collect(tree: dict[str, Any], packages: list[str]) -> Evaluation:
    """Gather the `emit` and `task` sets of every rules package from a `data.rules` tree."""
    emits: list[dict[str, Any]] = []
    tasks: list[dict[str, Any]] = []
    for package in packages:
        node: Any = tree
        for part in package.split(".")[1:]:
            node = node.get(part, {})
        emits += node.get("emit", [])
        tasks += node.get("task", [])
    for output in emits + tasks:
        if "name" not in output or "rule" not in output:
            msg = f"rule output without name or rule id: {sorted(output)}"
            raise EvaluationError(msg)
    return Evaluation(emits, tasks)


class _Child:
    """One evaluation process."""

    def __init__(self, modules: dict[str, str]) -> None:
        command = [sys.executable, str(Path(__file__).with_name("child.py"))]
        self.process = subprocess.Popen(  # noqa: S603 - our own file
            command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf-8", start_new_session=True
        )
        self.ask(json.dumps(modules), answer=False)

    def ask(self, line: str, *, answer: bool = True) -> str:
        if self.process.stdin is None or self.process.stdout is None:
            return ""
        self.process.stdin.write(line + "\n")
        self.process.stdin.flush()
        return self.process.stdout.readline() if answer else ""

    def stop(self) -> None:
        self.process.kill()
        with contextlib.suppress(OSError):  # unsent bytes of a dead process
            self.process.communicate()

    def megabytes(self) -> int:
        """Memory in use; 0 where the system does not tell."""
        try:
            pages = int(Path(f"/proc/{self.process.pid}/statm").read_text(encoding="ascii").split()[1])
        except (OSError, ValueError, IndexError):
            return 0
        return pages * PAGE_BYTES // 2**20


class RegoEngine:
    """A ruleset loaded from a directory, evaluated in up to `processes` child processes."""

    def __init__(
        self,
        rules_dir: Path | str,
        *,
        processes: int = 4,
        timeout: float = 10,
        max_mb: int = 1024,
        verify: bool = True,
    ) -> None:
        """`timeout` limits one evaluation. A pass needs a few, so keep it well below `pass_timeout`.

        `max_mb` limits the memory of one process (Linux only).
        `verify=False` is for build and lint, which run rules before they are recorded.
        """
        self.rules_dir = Path(rules_dir)
        recorded = (self.rules_dir / "manifest.json").exists()
        if verify and not recorded:
            msg = f"no manifest.json: run `rulesaga build` ({self.rules_dir})"
            raise EvaluationError(msg)
        manifest = read_manifest(self.rules_dir) if recorded else {}
        if verify and not {"build", "depends_on"} <= set(manifest):
            msg = f"manifest.json is incomplete: run `rulesaga build` ({self.rules_dir})"
            raise EvaluationError(msg)
        # compared by the processor, which has the catalog too
        self.build: str | None = manifest["build"] if verify else None
        self.inputs: list[str] = manifest.get("inputs", [])  # read by rules, recorded by build
        self.depends_on: dict[str, list[str]] = manifest.get("depends_on", {})  # derived from rules by build
        self.app = app_digest(self.rules_dir, self.depends_on) if verify else ""
        files = [*rule_files(LIB_DIR), *rule_files(self.rules_dir)]
        self.modules = {path.as_posix(): path.read_text() for path in files}
        found = (_PACKAGE.search(source) for source in self.modules.values())
        self.packages = sorted({m.group(1) for m in found if m and m.group(1).startswith("rules.")})
        self.timeout = timeout
        self.max_mb = max_mb
        self._idle: queue.LifoQueue[_Child | None] = queue.LifoQueue()
        for _ in range(processes):
            self._idle.put(None)  # started on first use

    def check_build(self, catalog_digest: str) -> None:
        """Refuse to run when the application, the catalog or the library are not the ones `build` saw."""
        if self.build is not None and self.build != build_of(self.app, catalog_digest, library_digest()):
            msg = "the application, the catalog or the library changed since the last build: run `rulesaga build`"
            raise EvaluationError(msg)

    def evaluate(self, facts: dict[str, Any]) -> Evaluation:
        """Evaluate every rules package against `input.facts`."""
        # text goes as it is: regopy does not decode \uXXXX escapes, so "é" would not equal "é" in a rule
        line = json.dumps({"facts": facts}, ensure_ascii=False)
        line = line.encode("utf-8", "replace").decode()  # half a surrogate pair cannot be written
        # a process that died, for example in a shutdown, says nothing about the rules: try a new one
        answer = self._ask(line) or self._ask(line)
        if not answer:
            msg = "the rules process keeps dying"
            raise EvaluationError(msg)
        result = json.loads(answer)
        if "error" in result:
            msg = f"rule evaluation failed: {result['error']}"
            raise EvaluationError(msg)
        return collect(result["tree"], self.packages)

    def load_error(self) -> str:
        """Why regopy cannot load the modules, or run them without facts; empty when it can."""
        answer = json.loads(self._ask(json.dumps({"facts": {}})) or '{"error": "the rules process died"}')
        found = re.search(r"errormsg \d+:([^)]*)", answer.get("detail", ""))
        return (found.group(1) if found else answer.get("error", ""))[:200]

    def _ask(self, line: str) -> str:
        """Answer of a child process; empty when it died."""
        child = self._idle.get()
        done, answer, verdict = threading.Event(), "", []
        left = time_left()
        limit = self.timeout if left is None else max(min(self.timeout, left), 0)
        try:
            child = child or _Child(self.modules)
            guard = threading.Thread(target=self._guard, args=(child, done, verdict, limit), daemon=True)
            guard.start()
            try:
                answer = child.ask(line)
            finally:
                done.set()
                guard.join()
        except OSError:
            pass  # it died before reading the question
        finally:
            if child is not None and not answer:
                child.stop()
                child = None  # the next evaluation starts a new one
            self._idle.put(child)
        if verdict and not answer:
            msg = f"one evaluation needed more than {verdict[0]}"
            raise EvaluationError(msg)
        return answer

    def _guard(self, child: _Child, done: threading.Event, verdict: list[str], limit: float) -> None:
        """Stop a process that takes too long or too much memory."""
        end = time.monotonic() + limit
        while not done.wait(max(0, min(0.1, end - time.monotonic()))):
            if time.monotonic() >= end:
                verdict.append(f"{limit:g} seconds")
            elif child.megabytes() > self.max_mb:
                verdict.append(f"{self.max_mb} MB")
            if verdict:
                child.process.kill()
                return
