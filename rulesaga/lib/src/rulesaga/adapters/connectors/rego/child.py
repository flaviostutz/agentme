"""Evaluates one ruleset in its own process; started by `RegoEngine`, one JSON line in, one out.

A separate process because regopy never frees memory when it is loaded after the Temporal SDK
(measured with regopy 1.5.2 and temporalio 1.38 on Linux). It also stops a runaway or crashing rule
from taking the worker down. Import nothing but the standard library and regopy here.
"""

import contextlib
import json
import os
from pathlib import Path

from regopy import Interpreter


def evaluate(modules: dict[str, str], facts: str) -> str:
    """Return the `data.rules` tree as {"tree": ...}, or {"error": message}."""
    try:
        interpreter = Interpreter()
        interpreter.strict_built_in_errors = True
        for name, source in modules.items():
            interpreter.add_module(name, source)
        interpreter.set_input_term(facts)
        output = interpreter.query("data.rules")
        if not output.ok():
            return json.dumps({"error": str(output)})
        return json.dumps({"tree": json.loads(str(output))["expressions"][0]})
    except Exception as error:  # noqa: BLE001 - regopy reports some failures as plain exceptions
        # `detail` may quote facts, so only lint reads it
        return json.dumps({"error": type(error).__name__, "detail": str(error)[:2000]})


def main() -> None:
    """Read the modules, then answer until the parent closes the pipe or dies."""
    with contextlib.suppress(OSError):  # Linux: when memory runs out, end this process and not the worker
        Path("/proc/self/oom_score_adj").write_text("1000", encoding="ascii")
    answers = os.fdopen(os.dup(1), "w", encoding="utf-8")
    os.dup2(2, 1)  # anything a library prints must not mix with the answers
    questions = os.fdopen(os.dup(0), encoding="utf-8")  # whatever the locale of the worker says
    modules = json.loads(questions.readline())
    for line in questions:
        answers.write(evaluate(modules, line) + "\n")
        answers.flush()


if __name__ == "__main__":
    main()
