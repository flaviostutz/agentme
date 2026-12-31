"""The known bugs of each engine, `opa` included, each with a probe that shows it.

usage: python known.py <report file>     says which bugs still show; fails when the list is out of date

A probe states the right answer itself, so that `opa` is tested like the others. A bug "shows" when the engine does
not give that answer. The run fails when a listed bug no longer shows (the library was fixed or changed: update this
list and README.md), when a title is missing from README.md, or when `opa` disagrees with a right answer stated for
another engine.
"""

import json
import sys
from dataclasses import dataclass
from importlib.util import find_spec
from pathlib import Path

from attack import ENGINES, HEAD, canon, run

ERROR = object()  # the right answer is a failed evaluation
NOTHING = object()  # the right answer is that `r` is undefined


@dataclass
class Bug:
    engine: str
    title: str  # as written in README.md
    body: str  # rules of the probe; `r` is what is compared
    right: object  # value of `r`, ERROR or NOTHING
    data: str = "{}"


def rule(expression: str) -> str:
    return f"r := {expression}"


DECIMALS = '{"a": 0.1, "b": 0.2}'
QUOTE = '{"s": "a\\"b"}'

BUGS = [
    # regopy: wrong answers without an error
    Bug("regopy", "`min` orders numbers as text", rule("min([9, 10])"), 9),
    Bug("regopy", "`max` orders numbers as text", rule("max([100, 20, 3])"), 100),
    Bug("regopy", "`sort` orders numbers as text", rule("sort([10, 9, 100])"), [9, 10, 100]),
    Bug("regopy", "text compares as lower than numbers", rule('"5" > 5'), True),
    Bug("regopy", "mixed types sort in the wrong order", rule('sort([1, "a", null])'), [None, 1, "a"]),
    Bug("regopy", "`max([]) > 0` is false instead of undefined", rule("max([]) > 0"), NOTHING),
    Bug("regopy", "`object.union` does not merge nested objects",
        rule('object.union({"a": {"x": 1}}, {"a": {"y": 2}})'), {"a": {"x": 1, "y": 2}}),  # fmt: skip
    Bug("regopy", "`semver.compare` orders versions wrongly", rule('semver.compare("10.0.0", "2.0.0")'), 1),
    Bug("regopy", "quotes and backslashes in input are not decoded", rule("count(input.s)"), 3, QUOTE),
    Bug("regopy", "escaped non-ASCII text in input is not decoded", rule('input.s == "é"'), True, '{"s": "\\u00e9"}'),
    Bug("regopy", "`upper` misses accented letters", rule('upper("é")'), "É"),
    Bug("regopy", "`sprintf` prints `%q` as it is", rule('sprintf("%q", ["a"])'), '"a"'),
    Bug("regopy", "`format_int` of a negative number in hex is wrong", rule("format_int(-255, 16)"), "-ff"),
    Bug("regopy", "`concat` of a set is not sorted", rule('concat(",", {"b", "a", "c"})'), "a,b,c"),
    Bug("regopy", "`walk` returns another order",
        rule('[p | walk({"b": 2, "a": 2}, [p, v]); v == 2]'), [["a"], ["b"]]),  # fmt: skip
    Bug("regopy", "`urlquery.encode` encodes a space differently", rule('urlquery.encode("a b")'), "a+b"),
    Bug("regopy", "`json.marshal` does not escape `<` and `>`", rule('json.marshal("<>")'), '"\\u003c\\u003e"'),
    Bug("regopy", "large numbers are written differently as text", rule('sprintf("%v", [1000000.0])'), "1e+06"),
    Bug("regopy", "number keys that collide as text keep the other value", rule('{1: "a", "1": "b"}'), {"1": "b"}),
    # regopy: failures
    Bug("regopy", "a zero remainder can be printed as `00`, unreadable", rule("[30000 % 10000, 100000 % 10000]"), [0, 0]),
    Bug("regopy", "timestamps ending in `Z` cannot be parsed",
        rule('time.parse_rfc3339_ns("2026-12-01T09:30:00Z")'), 1796117400000000000),  # fmt: skip
    Bug("regopy", "`\\p{L}` regexes fail", rule('regex.match("^\\\\p{L}+$", "abc")'), True),
    Bug("regopy", "`net.cidr_contains` fails", rule('net.cidr_contains("10.0.0.0/8", "10.1.1.1")'), True),
    Bug("regopy", "`sprintf` fails on very large numbers",
        rule('sprintf("%d", [100000000000000000000])'), "100000000000000000000"),  # fmt: skip
    Bug("regopy", "`every` fails", "r if every x in [1] { x > 0 }", True),
    Bug("regopy", "`some k, v in` fails inside comprehensions", rule('[k | some k, _ in {"a": 1}]'), ["a"]),
    # regopy: hangs, and accepts what opa rejects
    Bug("regopy", "`replace` with an empty pattern hangs", rule('replace("aaa", "", "-")'), "-a-a-a-"),
    Bug("regopy", "a backtracking regex hangs", rule(f'regex.match("^(a+)+$", "{"a" * 60}!")'), False),
    Bug("regopy", "`to_number` accepts hex", rule('to_number("0x10")'), ERROR),
    Bug("regopy", "`to_number` accepts padded text", rule('to_number(" 1 ")'), ERROR),
    Bug("regopy", "regex lookahead is accepted", rule('regex.match("a(?=b)", "ab")'), ERROR),
    Bug("regopy", "`sum` of text is accepted", rule('sum(["a"])'), ERROR),
    Bug("regopy", "an index out of range is accepted", rule("[1, 2][5]"), ERROR),
    Bug("regopy", "an unsafe `_` under `not` is accepted", "r if not input.a[_] == 9", ERROR, '{"a": [1]}'),
    # regorus: wrong answers without an error
    Bug("regorus", "decimals are floating point", rule("input.a + input.b == 0.3"), True, DECIMALS),
    Bug("regorus", "a limit check on decimals flips", rule("25.05 - 25 <= 0.05"), True),
    Bug("regorus", "integers beyond 64 bits lose precision",
        rule("input.n"), 18446744073709551617, '{"n": 18446744073709551617}'),  # fmt: skip
    Bug("regorus", "long products lose precision",
        rule("123456789012345678 * 987654321098765432"), 123456789012345678 * 987654321098765432),  # fmt: skip
    Bug("regorus", "`count` of an emoji is 2", rule('count("😀")'), 1),
    Bug("regorus", '`upper("ß")` gives `SS`', rule('upper("ß")'), "ß"),
    Bug("regorus", '`lower("İ")` differs', rule('lower("İ")'), "i"),
    Bug("regorus", "`time.add_date` from a month end differs",
        rule("time.date(time.add_date(1769817600000000000, 0, 1, 0))"), [2026, 3, 3]),  # fmt: skip
    Bug("regorus", "`json.marshal` does not escape `<` and `>`", rule('json.marshal("<>")'), '"\\u003c\\u003e"'),
    Bug("regorus", "large numbers are written differently as text", rule('sprintf("%v", [1000000.0])'), "1e+06"),
    Bug("regorus", "some mixed types compare differently", rule('{"a": 1} < {1}'), True),
    Bug("regorus", "nested values sort differently", rule('sort([{1}, {"a": 1}])'), [{"a": 1}, [1]]),
    # regorus: failures, and accepts what opa rejects
    Bug("regorus", "`crypto.sha256` is missing from the build", rule('count(crypto.sha256("a"))'), 64),
    Bug("regorus", "a comprehension that reuses a variable name fails",
        "f(e) := e\nr contains n if { some e in [1]; p := f(e); n := count([1 | some e in [1]; f(e) == p]) }", [1]),  # fmt: skip
    Bug("regorus", "an object holding an undefined function result fails",
        "f(x) := 1 / x if x > 0\nr contains [x, f(x)] if { some x in [0, 2] }", [[2, 0.5]]),  # fmt: skip
    Bug("regorus", "`some x in` over a string fails", rule('[c | some c in "ab"]'), []),
    Bug("regorus", "`\\p{L}` with a repetition exceeds a size limit",
        rule('regex.match(`^[\\p{L}0-9 -]{3,}$`, "abc")'), True),  # fmt: skip
    Bug("regorus", "input nested over 32 levels fails",
        rule("count(input)"), 1, '{"a":' * 40 + "1" + "}" * 40),  # fmt: skip
    Bug("regorus", "`1e400` fails", rule("1e400 > 0"), True),
    Bug("regorus", "`sprintf` with a missing argument fails", rule('count(sprintf("%s %s", ["a"])) > 0'), True),
    Bug("regorus", "`to_number` accepts padded text", rule('to_number(" 1 ")'), ERROR),
    Bug("regorus", "an index out of range is accepted", rule("[1, 2][5]"), ERROR),
    Bug("regorus", "an unsafe `_` under `not` is accepted", "r if not input.a[_] == 9", ERROR, '{"a": [1]}'),
    # wasm
    Bug("wasm", "divide by zero drops the rule silently", rule("1 / input.z"), ERROR, '{"z": 0}'),
    Bug("wasm", "a bad regex drops the rule silently", rule('regex.match("(", "a")'), ERROR),
    Bug("wasm", "bad JSON drops the rule silently", rule('json.unmarshal("{")'), ERROR),
    Bug("wasm", "bad base64 drops the rule silently", rule('base64.decode("!!!")'), ERROR),
    Bug("wasm", "an invalid `to_number` drops the rule silently", rule('to_number("0x10")'), ERROR),
    Bug("wasm", "an error inside a comprehension is swallowed", rule("count([1 | 1 / input.z > 0])"), ERROR, '{"z": 0}'),
    Bug("wasm", "sets come back in another order", rule("{v | some v in [10, 2, 33, 4, 5, 0]}"), [0, 2, 4, 5, 10, 33]),
    Bug("wasm", "`concat` of a set is not sorted", rule('concat(",", {"b", "a", "c"})'), "a,b,c"),
    Bug("wasm", "`json.marshal` differs", rule('json.marshal("<>")'), '"\\u003c\\u003e"'),
    Bug("wasm", "`sprintf` must be written by the host", rule('sprintf("%d", [1])'), "1"),
    Bug("wasm", "`time` functions must be written by the host",
        rule('time.parse_rfc3339_ns("2026-12-01T09:30:00Z")'), 1796117400000000000),  # fmt: skip
    Bug("wasm", "`crypto.sha256` must be written by the host", rule('count(crypto.sha256("a"))'), 64),
    Bug("wasm", "a package where a function reads a rule does not compile", "a := 1\nf(x) := x + a\nr := f(1)", 2),
    Bug("wasm", "a `not` inside a function does not compile",
        "f(l) if not has_bad(l)\nhas_bad(l) if { some x in l; x <= 0 }\nr := [b | b := f([1, -1])]", []),  # fmt: skip
    # opa, the reference of the other tests
    Bug("opa", "division is inexact on a boundary",
        rule("floor((1 - (6000 / (200000 * (1 - 0.995)))) * 100)"), -500),  # fmt: skip
    Bug("opa", "rounding a decimal half goes down", rule("round((1.0245 - 1) * 1000)"), 25),
    Bug("opa", '`sprintf("%.2f")` of a whole number prints `%!f`', rule('sprintf("%.2f", [3])'), "3.00"),
    Bug("opa", "a missing `sprintf` argument is not an error", rule('sprintf("%s %s", ["a"])'), ERROR),
    Bug("opa", '`to_number("+1")` gives an internal JSON error', rule('to_number("+1")'), 1),
]  # fmt: skip


def behaviour(bug: Bug, got: dict) -> str | None:
    """How the engine differs from the right answer, or None when it does not."""
    if "hang" in got or "crash" in got:
        return "hangs" if "hang" in got else "crashes"
    if "error" in got:
        return None if bug.right is ERROR else "fails"
    if bug.right is ERROR:
        return "accepts"
    answer = got["ok"]
    if bug.right is NOTHING:
        return "wrong value" if "r" in answer else None
    return None if "r" in answer and canon(answer["r"]) == canon(bug.right) else "wrong value"


def probe(bug: Bug, engine: str) -> tuple[str | None, dict]:
    got = run(engine, HEAD + bug.body + "\n", bug.data)
    return behaviour(bug, got), got


def main(report: Path) -> None:
    readme = (Path(__file__).parent / "README.md").read_text()
    installed = {"opa"} | {name for name, package in ENGINES.items() if find_spec(package)}
    lines, tallies, problems = [], {}, []
    for bug in BUGS:
        if f"| {bug.title} |" not in readme:
            problems.append(f"{bug.engine}: not in README.md: {bug.title}")
        if bug.engine not in installed:
            continue
        shows, got = probe(bug, bug.engine)
        tally = tallies.setdefault(bug.engine, {})
        tally[shows or "no longer shows"] = tally.get(shows or "no longer shows", 0) + 1
        if shows is None:
            problems.append(f"{bug.engine}: no longer shows: {bug.title}")
        elif bug.engine != "opa":
            reference, answer = probe(bug, "opa")
            if reference is not None:
                problems.append(f"{bug.engine}: opa does not give the right answer of: {bug.title}: {answer}")
        lines.append({"engine": bug.engine, "bug": bug.title, "shows": shows, "got": got})
    report.parent.mkdir(parents=True, exist_ok=True)
    text = "".join(json.dumps(line, ensure_ascii=False, default=str) + "\n" for line in lines)
    report.write_text(text.encode("utf-8", "replace").decode())
    print(f"{len(BUGS)} known bugs")
    for engine in ["regopy", "regorus", "wasm", "opa"]:
        if engine not in tallies:
            print(f"  {engine:8} left out, not installed")
            continue
        counts = ", ".join(f"{kind} {count}" for kind, count in sorted(tallies[engine].items(), key=lambda i: -i[1]))
        print(f"  {engine:8} {sum(tallies[engine].values())} probed: {counts}")
    print(f"details: {report}")
    if problems:
        sys.exit("\n".join(["the list of known bugs is out of date:", *problems]))


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
