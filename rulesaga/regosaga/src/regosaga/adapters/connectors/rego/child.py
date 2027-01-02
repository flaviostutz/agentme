"""Evaluates one ruleset in its own process; started by `RegoEngine`, one JSON line in, one out.

A separate process because only that stops a runaway or crashing rule without taking the worker down, and because
regopy never frees memory when it is loaded after the Temporal SDK (measured with regopy 1.5.2 and temporalio 1.38
on Linux). It runs the one engine it is told to, `regorus` or `regopy`. Import nothing but the standard library here,
that engine and the `functions.py` beside this file.

regopy compiles the rules and their data once into a bundle. A bundle reports no reason for a failure, so a failed
evaluation is repeated without it, which also covers rules that cannot be compiled.
"""

import contextlib
import json
import os
import runpy
from collections.abc import Callable
from pathlib import Path
from typing import Any

UNLIMITED = 10**9  # regorus refuses large files and long lines unless told otherwise


def _failed(error: Exception) -> str:
    # `detail` may quote facts, so only lint reads it
    return json.dumps({"error": type(error).__name__, "detail": str(error)[:2000]})


def _library_functions() -> dict[str, Any]:
    """`functions.py` beside this file, run by its path: importing `regosaga` would load all of it."""
    return runpy.run_path(str(Path(__file__).with_name("functions.py")))


def _regorus(modules: dict[str, str], data: str) -> Callable[[str], str]:
    import regorus  # noqa: PLC0415 - only the engine that runs is loaded

    try:
        engine = regorus.Engine()  # ty: ignore[missing-attribute] - the wheel ships no types
        engine.set_policy_length_config(max_col=UNLIMITED, max_file_bytes=UNLIMITED, max_lines=UNLIMITED)
        library = _library_functions()
        for name, arity, function in library["FUNCTIONS"]:
            engine.add_extension(f"{library['NAMESPACE']}.{name}", arity, function)
        for name, source in modules.items():
            engine.add_policy(name, source)
        engine.add_data_json(data)
    except Exception as error:  # noqa: BLE001 - every question gets the reason
        answer = _failed(error)
        return lambda _facts: answer

    def run(facts: str) -> str:
        try:
            engine.set_input_json(facts)
            found = json.loads(engine.eval_query_as_json("data.rules")).get("result")
            return json.dumps({"tree": found[0]["expressions"][0]["value"] if found else {}})
        except Exception as error:  # noqa: BLE001 - a rule that fails
            return _failed(error)

    return run


def _interpreter() -> Any:
    from regopy import Interpreter  # noqa: PLC0415 - only the engine that runs is loaded

    made = Interpreter()
    made.strict_built_in_errors = True
    return made


def _regopy(modules: dict[str, str], data: str) -> Callable[[str], str]:
    def loaded() -> Any:
        made = _interpreter()
        for name, source in modules.items():
            made.add_module(name, source)
        made.add_data_json(data)
        return made

    def anew(facts: str) -> str:
        try:
            runner = loaded()
            runner.set_input_term(facts)
            output = runner.query("data.rules")
            if not output.ok():
                return json.dumps({"error": str(output)})
            return json.dumps({"tree": json.loads(str(output))["expressions"][0]})
        except Exception as error:  # noqa: BLE001 - regopy reports some failures as plain exceptions
            return _failed(error)

    try:
        keeper, runner = loaded(), _interpreter()
        bundle = keeper.build("tree=data.rules")
    except Exception:  # noqa: BLE001 - `anew` says what is wrong
        return anew

    def run(facts: str) -> str:
        try:
            runner.set_input_term(facts)
            output = runner.query_bundle(bundle)
            if output.ok():
                return json.dumps({"tree": json.loads(str(output))["bindings"]["tree"]})
        except Exception:  # noqa: BLE001, S110 - `anew` says what is wrong
            pass
        return anew(facts)

    return run


_ENGINES = {"regorus": _regorus, "regopy": _regopy}
READY = "ready\n"


def compiled(engine: str, modules: dict[str, str], data: str = "{}") -> Callable[[str], str]:
    """The rules and data loaded once into `engine`; the function evaluates facts.

    It returns the `data.rules` tree as {"tree": ...}, or {"error": message}.
    """
    return _ENGINES[engine](modules, data)


def main() -> None:
    """Read the engine, modules and data, then answer until the parent closes the pipe or dies."""
    with contextlib.suppress(OSError):  # Linux: when memory runs out, end this process and not the worker
        Path("/proc/self/oom_score_adj").write_text("1000", encoding="ascii")
    answers = os.fdopen(os.dup(1), "w", encoding="utf-8")
    os.dup2(2, 1)  # anything a library prints must not mix with the answers
    questions = os.fdopen(os.dup(0), encoding="utf-8")  # whatever the locale of the worker says
    loaded = json.loads(questions.readline())
    answer = compiled(loaded["engine"], loaded["modules"], loaded["data"])
    answers.write(READY)  # tells the parent how long loading took
    answers.flush()
    for line in questions:
        answers.write(answer(line) + "\n")
        answers.flush()


if __name__ == "__main__":
    main()
