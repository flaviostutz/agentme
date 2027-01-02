"""One `opa eval` in a process of its own, with the time and memory limits of an evaluation."""

import json
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any

from regosaga.app.evaluation.ports import EvaluationError

PAGE_BYTES = 4096


def megabytes(pid: int) -> int:
    """Memory a process uses; 0 where the system does not tell."""
    try:
        pages = int(Path(f"/proc/{pid}/statm").read_text(encoding="ascii").split()[1])
    except (OSError, ValueError, IndexError):
        return 0
    return pages * PAGE_BYTES // 2**20


def opa_tree(files: list[Path], data: str, facts: str, timeout: float | None, max_mb: int | None) -> dict[str, Any]:
    """The `data.rules` tree of the rules files with `data` as data and `facts` as `input`."""
    if timeout is not None and timeout <= 0:
        raise _too_slow(timeout)
    if (opa := shutil.which("opa")) is None:
        msg = "the opa binary is not installed"
        raise EvaluationError(msg)
    with tempfile.NamedTemporaryFile("w", suffix=".json", encoding="utf-8") as loaded:
        loaded.write(data)
        loaded.flush()
        command = [opa, "eval", "--format", "json", "--strict-builtin-errors", "--stdin-input"]
        command += [part for path in (*files, loaded.name) for part in ("-d", str(path))]
        process = subprocess.Popen(  # noqa: S603 - fixed arguments, no shell
            [*command, "data.rules"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            encoding="utf-8",
        )
        try:
            output, errors = _wait(process, facts, timeout, max_mb)
        finally:
            if process.poll() is None:
                process.kill()
                process.communicate()
    if process.returncode:
        msg = f"opa eval failed: {(errors.strip() or output.strip())[:300]}"
        raise EvaluationError(msg)
    found = json.loads(output).get("result")  # absent when there is no rule at all
    return found[0]["expressions"][0]["value"] if found else {}


def _too_slow(timeout: float) -> EvaluationError:
    return EvaluationError(f"one evaluation needed more than {timeout:g} seconds")


def _wait(process: subprocess.Popen, facts: str, timeout: float | None, max_mb: int | None) -> tuple[str, str]:
    end = None if timeout is None else time.monotonic() + timeout
    given: str | None = facts
    while True:
        try:
            answer = process.communicate(given, timeout=0.1)
        except subprocess.TimeoutExpired:
            given = None  # already on its way
            if max_mb is not None and megabytes(process.pid) > max_mb:
                msg = f"one evaluation needed more than {max_mb} MB"
                raise EvaluationError(msg) from None
        else:
            if end is None or time.monotonic() <= end:
                return answer
        if end is not None and time.monotonic() > end:
            raise _too_slow(timeout)  # ty: ignore[invalid-argument-type] - set when `end` is
