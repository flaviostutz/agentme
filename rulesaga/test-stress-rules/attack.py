"""Tries to break regopy, Regorus and OPA compiled to WASM with odd rules and inputs; `opa eval` says what is right.

usage: python attack.py <report file>     every case; disagreements go to the report, totals to the screen

Each engine runs each case in a process of its own, so that a crash or a hang is a result too.
`regopy` is run by the library's own `child.evaluate`, with strict built-in errors. Inputs are written as the
library writes them. Regorus and WASM are left out when their Python packages are not installed.
"""

import json
import subprocess
import sys
from decimal import Decimal
from importlib.util import find_spec
from pathlib import Path

from rulesaga.adapters.connectors.rego.analyze import opa_binary

TIMEOUT_S = 20
HEAD = "package rules.t.c\nimport rego.v1\n"


def one(engine: str) -> None:
    """Read {"source", "input"} and print {"ok": value of the package} or {"error": text}."""
    case = json.loads(sys.stdin.read())
    try:
        if engine == "regopy":
            from rulesaga.adapters.connectors.rego.child import evaluate  # noqa: PLC0415

            answer = json.loads(evaluate({"c.rego": case["source"]}, case["input"]))
            if "error" in answer:
                raise RuntimeError(answer.get("detail") or answer["error"])
            tree = answer["tree"]
        elif engine == "wasm":
            tree = as_wasm(case)
        else:
            import regorus  # noqa: PLC0415

            found = regorus.Engine()
            found.add_policy("c.rego", case["source"])
            found.set_input_json(case["input"])
            tree = json.loads(found.eval_query_as_json("data.rules"))  # numbers read as the library reads them
            tree = tree["result"][0]["expressions"][0]["value"]
        print(json.dumps({"ok": tree.get("t", {}).get("c", {})}))
    except BaseException as error:  # noqa: BLE001 - a panic of the Rust library is not an Exception
        print(json.dumps({"error": f"{type(error).__name__}: {' '.join(str(error).split())[:200]}"}))


def as_wasm(case: dict) -> dict:
    """Compile one rules file with `opa build -t wasm` and evaluate it."""
    import tempfile  # noqa: PLC0415
    from pathlib import Path  # noqa: PLC0415

    from wasm import Wasm  # noqa: PLC0415

    with tempfile.TemporaryDirectory() as work:
        file = Path(work) / "c.rego"
        file.write_text(case["source"])
        if "emit contains" not in case["source"]:
            return Wasm([file], Path(work)).evaluate(case["input"])
        # `opa build -e rules` refuses a package in which a function reads a rule, so a whole package is asked
        # for through its outputs
        outputs = Path(work) / "entry.rego"
        outputs.write_text('package entry\nimport rego.v1\nt := {"c": {"emit": data.rules.t.c.emit, "task": data.rules.t.c.task}}\n')
        return Wasm([file, outputs], Path(work), "entry").evaluate(case["input"])


def run(engine: str, source: str, data: str) -> dict:
    case = json.dumps({"source": source, "input": data})
    try:
        if engine == "opa":
            done = subprocess.run(
                [opa_binary(), "eval", "--format", "json", "--strict-builtin-errors", "--stdin-input", "-d", rego_file(source), "data.rules"],
                input=data, capture_output=True, text=True, timeout=TIMEOUT_S, check=False)  # fmt: skip
            if done.returncode:
                return {"error": " ".join((done.stderr or done.stdout).split())[:200]}
            tree = json.loads(done.stdout)["result"][0]["expressions"][0]["value"]
            return {"ok": tree.get("t", {}).get("c", {})}
        done = subprocess.run([sys.executable, __file__, "--one", engine], input=case, capture_output=True,
                              text=True, timeout=TIMEOUT_S, check=False)  # fmt: skip
    except subprocess.TimeoutExpired:
        return {"hang": f"no answer in {TIMEOUT_S} s"}
    if done.returncode or not done.stdout.strip():
        return {"crash": f"exit {done.returncode}: {done.stderr.strip()[-200:]}"}
    return json.loads(done.stdout.strip().splitlines()[-1])


def rego_file(source: str) -> str:
    import tempfile  # noqa: PLC0415

    with tempfile.NamedTemporaryFile("w", suffix=".rego", delete=False) as file:
        file.write(source)
    return file.name


def canon(value, *, ordered: bool = True):
    """Comparable form: numbers by value, booleans apart from numbers; optionally ignoring array order."""
    if isinstance(value, bool) or value is None:
        return ("b", str(value))
    if isinstance(value, (int, float, Decimal)):
        return ("n", Decimal(str(value)).normalize())
    if isinstance(value, str):
        return ("s", value)
    if isinstance(value, list):
        items = [canon(v, ordered=ordered) for v in value]
        return ("a", tuple(items if ordered else sorted(items, key=repr)))
    return ("o", tuple(sorted((k, canon(v, ordered=ordered)) for k, v in value.items())))


def verdict(expected: dict, got: dict) -> str:
    """ok, or how the answer differs from opa's."""
    if "hang" in got or "crash" in got:
        return "HANG" if "hang" in got else "CRASH"
    if "error" in expected:
        return "ok" if "error" in got else "ANSWERS where opa fails"
    if "error" in got:
        return "NEEDS host built-in" if "host would have to provide" in got["error"] else "FAILS where opa answers"
    if canon(expected["ok"]) == canon(got["ok"]):
        return "ok"
    return "other order" if canon(expected["ok"], ordered=False) == canon(got["ok"], ordered=False) else "WRONG"


def cases() -> list[tuple[str, str, str, str]]:
    """(group, name, rules, input). A rule named r holds what is compared."""
    found: list[tuple[str, str, str, str]] = []

    def add(group: str, name: str, body: str, data: object = None) -> None:
        text = data if isinstance(data, str) else json.dumps(data if data is not None else {})
        found.append((group, name, body if "r " in body or "r[" in body or "r contains" in body else f"r := {body}", text))

    for name, body in {
        "big integer": "9007199254740993", "huge integer sum": "100000000000000000000000000000 + 1",
        "float sum": "0.1 + 0.2", "float equality": "0.1 + 0.2 == 0.3", "int equals float": "1 == 1.0",
        "division": "7 / 2", "exact division": "6 / 2", "negative modulo": "-7 % 3", "float modulo": "7.5 % 2",
        "minus zero": "-0.0", "giant exponent": "1e400", "tiny": "1e-400", "money cents": "1999999999999.99 * 100",
        "long product": "123456789012345678 * 987654321098765432", "round half": "[round(2.5), round(-2.5), floor(-1.5), ceil(-1.5)]",
        "abs big": "abs(-9223372036854775808)", "range down": "numbers.range(3, -3)", "format_int": "format_int(-255, 16)",
        "to_number forms": '[to_number("1e3"), to_number("-0"), to_number(true), to_number(null)]',
        "min by size": "min([9, 10])", "max by size": "max([100, 20, 3])", "sort by size": "sort([10, 9, 100])",
        "zero remainder": "[30000 % 10000, 100000 % 10000]", "to_number hex": 'to_number("0x10")', "to_number inf": 'to_number("Inf")',
    }.items():  # fmt: skip
        add("numbers", name, body)
    for name, body in {
        "big from input": "input.n + 1", "big from input equality": "input.n == 9007199254740993",
        "long decimal from input": "input.d * 3",
    }.items():
        add("numbers", name, body, '{"n": 9007199254740993, "d": 0.1000000000000000000000001}')

    for name, body in {
        "count emoji": 'count("👨‍👩‍👧é")', "substring unicode": 'substring("áéíóú", 1, 2)', "upper sharp s": 'upper("ß İ ǅ")',
        "lower dotted I": 'lower("İSTANBUL")', "indexof unicode": 'indexof("ááb", "b")', "nul inside": 'count("a\\u0000b")',
        "nul equality": '"a\\u0000b" == "a"', "surrogate pair escape": '"\\ud83d\\ude00"', "split empty": 'split("abc", "")',
        "split absent": 'split("", ",")', "trim set": 'trim("  --x--  ", " -")', "replace empty": 'replace("aaa", "", "-")',
        "substring past end": 'substring("abc", 10, 1)', "substring negative": 'substring("abc", -1, 1)',
        "sprintf mixed": 'sprintf("%v|%v|%v|%v|%v", [1.5, "a", {"k": [1]}, {3, 1, 2}, null])',
        "sprintf big": 'sprintf("%d", [100000000000000000000])', "sprintf float": 'sprintf("%.3f|%v", [2.0005, 1e21])',
        "sprintf missing": 'sprintf("%s %s", ["a"])', "sprintf percent": 'sprintf("100%% %q", ["a\\"b"])',
        "concat set": 'concat(",", {"b", "a", "c"})', "startswith empty": 'startswith("", "")',
        "strings reverse": 'strings.reverse("ab👍")', "contains": 'contains("abc", "")',
    }.items():  # fmt: skip
        add("strings", name, body)

    for name, body in {
        "regex backtracking": 'regex.match("^(a+)+$", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!")',
        "regex unicode class": 'regex.match("^\\\\p{L}+$", "ação")', "regex split": 'regex.split("[,;]+", "a,;b;c")',
        "regex find": 'regex.find_n("[0-9]+", "a1b22c333", -1)', "regex lookahead": 'regex.match("a(?=b)", "ab")',
        "regex newline": 'regex.match("^a.b$", "a\\nb")', "glob": 'glob.match("*.a.com", ["."], "x.y.a.com")',
        "semver": 'semver.compare("1.0.0-alpha", "1.0.0")', "semver major": 'semver.compare("10.0.0", "2.0.0")', "sha256": 'crypto.sha256("ção")',
        "base64": 'base64.decode(base64.encode("é👍"))', "bad base64": 'base64.decode("!!!")', "urlquery": 'urlquery.encode("a b&c=é")',
        "json marshal": 'json.marshal({"b": {2, 1}, "a": [1.50, "é", "<>"]})', "json duplicate keys": 'json.unmarshal("{\\"a\\":1,\\"a\\":2}")',
        "units": 'units.parse_bytes("1.5GiB")', "net contains": 'net.cidr_contains("10.0.0.0/8", "10.255.0.1")',
    }.items():  # fmt: skip
        add("builtins", name, body)

    for name, value in {
        "parse offset": 'time.parse_rfc3339_ns("2026-02-28T23:30:00-03:00")', "parse leap day": 'time.parse_rfc3339_ns("2028-02-29T00:00:00Z")',
        "parse bad day": 'time.parse_rfc3339_ns("2026-02-29T00:00:00Z")', "parse far future": 'time.parse_rfc3339_ns("2500-01-01T00:00:00Z")',
        "parse no zone": 'time.parse_rfc3339_ns("2026-01-01T00:00:00")', "date": "time.date(1767225599000000000)",
        "weekday zone": 'time.weekday([1767225599000000000, "America/Sao_Paulo"])', "add month end": "time.date(time.add_date(1769817600000000000, 0, 1, 0))",
        "diff": "time.diff(1709164800000000000, 1740787200000000000)", "format": 'time.format(1767225599123456789)',
    }.items():  # fmt: skip
        add("time", name, value)

    items = {"items": {"b": 2, "a": 1, "c": 3, "": 0, "__proto__": 4, "a.b": 5, "é": 6, "10": 10, "2": 2}}
    for name, body in {
        "weird keys": "{k: v | some k, v in input.items}", "key order": "[k | some k, _ in input.items]",
        "sum": "sum([v | some v in input.items])", "set of values": "{v | some v in input.items}",
        "sorted mixed": 'sort([1, "a", null, true, [1], {"a": 1}, {1}])', "max empty": "max([])", "sum empty": "sum([])",
        "slice out": "array.slice([1, 2, 3], -5, 100)", "array missing": "[1, 2][5]", "object get path": 'object.get(input, ["items", "a.b"], "no")',
        "object union": 'object.union({"a": {"x": 1}}, {"a": {"y": 2}})', "object remove": 'object.remove(input.items, {"a", "c"})',
        "set algebra": "[({1, 2} & {2, 3}), ({1, 2} | {3}), ({1, 2} - {2})]", "set of sets": "{{2, 1}, {1, 2}}",
        "set int float": "count({1, 1.0})", "object int keys": '{1: "a", "1": "b"}', "walk": "[p | walk(input, [p, v]); v == 2]",
        "comprehension some kv": "count([k | some k, v in input.items; v > 1])", "nested comprehension": "{k: [j | some j, _ in input.items; j < k] | some k, _ in input.items}",
        "object conflict in comprehension": '{"k": v | some v in [1, 2]}',
    }.items():  # fmt: skip
        add("collections", name, body, items)
    add("collections", "deep input", "count(input)", "{\"a\":" * 100 + "1" + "}" * 100)

    logic = {
        "negation of undefined": "r if not input.missing", "false is defined": "r if not input.no\n",
        "null is not false": 'r := "yes" if input.nil', "default": "default r := 7\nr := 1 if input.missing",
        "else chain": 'r := "a" if { input.missing } else := "b" if { input.n > 1 } else := "c"',
        "function bodies": 'f(x) := "big" if x > 5\nf(x) := "small" if x <= 5\nr := [f(1), f(9), f("s")]',
        "function conflict": "f(x) := 1 if x > 0\nf(x) := 2 if x > 1\nr := f(input.n)",
        "function default": "default f(_) := 0\nf(x) := x if x > 100\nr := f(input.n)",
        "complete same value twice": "r := 1 if input.n > 0\nr := 1 if input.n > 1",
        "partial set dedup": "r contains x if { some x in [1, 1, 2] }\nr contains 2 if input.n > 0",
        "object rule conflict": 'r[k] := v if { some k, v in {"a": 1} }\nr["a"] := 2',
        "recursion": "r := s\ns := r", "every true": "r if every x in input.list { x > 0 }",
        "every false": "r if every x in input.bad { x > 0 }", "every empty": "r if every x in [] { x > 0 }",
        "every in function": "f(l) if every x in l { x > 0 }\nr if f(input.bad)",
        "not in function": "f(l) if not has_bad(l)\nhas_bad(l) if { some x in l; x <= 0 }\nr := [b | b := f(input.bad)]",
        "not with iteration": "r if { not input.bad[_] == 99 }", "membership": '[1 in input.bad, 1, "a" in {"a": "b"}]',
        "compare mixed types": '[1 < "a", null < false, [2] > [1, 9], {"a": 1} < {1}]',
        "undefined in array": "r := [input.missing, 1]", "with keyword": "r := s with input.n as 100\ns := input.n",
        "unification": "r := [a, b] if { [a, 2] = [1, b] }", "shadowed names": "x := 1\nr := [x | some x in [2, 3]]",
    }  # fmt: skip
    for name, body in logic.items():
        text = body if "r " in body or "r[" in body or "r contains" in body else f"r := {body}"
        found.append(("logic", name, text, json.dumps({"n": 5, "no": False, "nil": None, "list": [1, 2], "bad": [1, -1]})))

    for name, body in {
        "divide by zero": "1 / input.z", "add text": 'input.z + "a"', "count number": "count(input.z)", "sum text": 'sum(["a"])',
        "bad regex": 'regex.match("(", "a")', "bad json": 'json.unmarshal("{")', "bad time": 'time.parse_rfc3339_ns("x")',
        "object get non object": 'object.get(5, "a", 1)', "error inside negation": "r if not 1 / input.z > 0",
        "error inside comprehension": "count([1 | 1 / input.z > 0])", "error guarded": "r if { input.z != 0; 1 / input.z > 0 }",
        "error in other body": 'r := "x" if 1 / input.z > 0\nr := "y" if input.z == 0', "range huge float": "numbers.range(1.5, 3)",
    }.items():  # fmt: skip
        add("errors", name, body, {"z": 0})

    edge = {"n": 5, "f": 5.0, "s": "5", "nil": None, "e": "", "l": [], "o": {}, "items": {"1": {"v": 1}, "2": {"v": None}, "x y": {}},
            "dot": {"a.b": 1, "a": {"b": 2}}, "rows": [{"id": "a", "v": 1}, {"id": "b", "v": 2}, {"id": "a", "v": 3}]}
    more = {
        # shapes a source system can send by mistake
        "iterate a string": "[c | some c in input.s]", "iterate a number": "[c | some c in input.n]",
        "iterate null": "[c | some c in input.nil]", "key of list on object": "input.items[0]", "text key": 'input.items["1"].v',
        "number key": "input.items[1]", "null field": "r := input.items[k].v if { k := \"2\" }",
        "missing vs null": '[object.get(input, "nil", "d"), object.get(input, "zz", "d")]', "empty string truthy": "r if input.e",
        "empty list truthy": "r if input.l", "text is not number": 'input.s == 5', "float is int": "input.f == input.n",
        "string above number": "input.s > input.n", "dotted key": 'input.dot["a.b"]', "nested path": "input.dot.a.b",
        "duplicate ids": "{row.id: row.v | some row in input.rows}", "duplicate ids grouped": "{row.id: {x.v | some x in input.rows; x.id == row.id} | some row in input.rows}",
        "count by id": "count({row.id | some row in input.rows})", "index and value": "[[i, row.id] | some i, row in input.rows]",
        "max of objects": "max(input.rows)", "min mixed": 'min([3, "a", null])', "sort unicode": 'sort(["é", "e", "f", "Z", "a", "10", "9"])',
        "case order": '"Z" < "a"', "set equals array": "{1} == [1]", "array order matters": "[1, 2] == [2, 1]",
        "int and float key": '{1: "a"}[1.0]', "float set member": "1.0 in {1, 2}", "bool is not 1": "true == 1",
        "intdiv style": "floor(-7 / 2)", "bits": "[bits.and(6, 3), bits.lsh(1, 62), bits.negate(0)]", "ceil negative": "ceil(-0.1)",
        "to_number spaces": 'to_number(" 1 ")', "to_number plus": 'to_number("+1")', "to_number empty": 'to_number("")',
        "number to text": '[sprintf("%v", [1.0]), sprintf("%v", [1000000.0]), sprintf("%v", [0.000001]), format_int(3.9, 10)]',
        "money total": "sum([1.1, 2.2, 3.3])", "threshold on total": "sum([0.1, 0.1, 0.1]) <= 0.3", "percent": "1000 * 0.07 == 70",
        "int money": "sum([110, 220, 330]) == 660",
        # less common syntax
        "ref head": 'r.p[k] := 1 if { some k in ["a", "b"] }', "ref head two keys": 'r[a][b] := a if { some a in ["x"]; some b in ["y", "z"] }',
        "object contains": 'r contains {"id": row.id} if { some row in input.rows }', "every key value": "r if every k, v in input.dot { k != v }",
        "regex replace": 'regex.replace("abc-123", "([a-z]+)-([0-9]+)", "$2-$1")', "strings count": 'strings.count("aaaa", "aa")',
        "any prefix": 'strings.any_prefix_match(["abc"], {"x", "a"})', "duration": 'time.parse_duration_ns("1h30m")',
        "reachable": 'graph.reachable({"a": ["b"], "b": ["c"], "c": ["a"]}, {"a"})', "object filter": 'object.filter(input.dot, ["a"])',
        "json filter": 'json.filter(input.dot, ["a/b"])', "json patch": 'json.patch({"a": [1]}, [{"op": "add", "path": "/a/-", "value": 2}])',
        "type name": "[type_name(input.n), type_name(input.nil), type_name({1}), type_name(input.f)]",
        "with mock": "r := s with time.now_ns as 1\ns := time.now_ns()", "self reference": "r := count(data.rules.t.c.s)\ns contains 1",
        "package walk": "count(data.rules.t.c.s)\ns := [1, 2]", "lazy conflict": "f(_) := 1\nf(x) := 2 if x > 100\nr := f(input.n)",
        "negated function": "f(x) if x > 100\nr if not f(input.n)", "undefined function in object": "f(x) := 1 / x if x > 0\nr contains [x, f(x)] if { some x in [0, 2] }",
        "comprehension reuses a name": "f(e) := e\nr contains [p, n] if { some e in [1, 2]; p := f(e); n := count([1 | some e in [1, 2]; f(e) == p]) }",
        "undefined function arg": "f(_) := 1\nr := f(input.zz)",
        "not on missing path": "r if not input.a.b.c.d", "comprehension on missing": "count([x | some x in input.zz])",
        "every on missing": "r if every x in input.zz { x }", "assign twice": "r := [a | some a in [1, 2, 3]; a != 2]",
        "empty aggregate compare": "max([v | some v in input.zz]) > 0",
    }
    for name, body in more.items():
        add("edge", name, body, edge)
    for name, data in {
        "unicode escapes in input": '{"s": "\\u00e9\\ud83d\\ude00"}', "lone surrogate in input": '{"s": "\\ud800"}',
        "nul in input": '{"s": "a\\u0000b"}', "quote and backslash": '{"s": "\\\"\\\\"}', "exponent in input": '{"s": 1E+2}',
        "negative zero in input": '{"s": -0.0}', "int beyond 64 bits": '{"s": 18446744073709551617}',
        "money as float": '{"s": 19.99}', "very small": '{"s": 4.9e-324}', "empty key": '{"s": {"": 1}}',
    }.items():
        add("input", name, "[input.s, count(sprintf(\"%v\", [input.s]))]" if "key" not in name else "input.s", data)
        add("input", name + ", echoed", "input.s", data)
    # text must compare equal whatever its language: facts were once sent escaped, which regopy does not decode
    text = {"name": "José", "city": "東京", "emoji": "😀", "quote": 'say "hi"', "path": "a\\b", "lines": "a\nb"}
    for name, body in {
        "accent literal": 'input.name == "José"', "other script literal": 'input.city == "東京"',
        "accent length": "count(input.name)", "emoji length": "count(input.emoji)", "upper accent": "upper(input.name)",
        "starts with": 'startswith(input.name, "Jos")', "quote literal": 'input.quote == "say \\"hi\\""',
        "backslash literal": 'input.path == "a\\\\b"', "newline literal": 'input.lines == "a\\nb"',
    }.items():  # fmt: skip
        add("text", name, body, text)
    return [(group, name, body, as_the_library_writes(data)) for group, name, body, data in found]


def as_the_library_writes(data: str) -> str:
    """Facts reach an engine as `RegoEngine.evaluate` serialises them."""
    return json.dumps(json.loads(data), ensure_ascii=False).encode("utf-8", "replace").decode()


ENGINES = {"regopy": "regopy", "regorus": "regorus", "wasm": "wasmtime"}  # engine -> package it needs


def main(report: Path) -> None:
    tallies: dict[str, dict[str, int]] = {n: {} for n, package in ENGINES.items() if find_spec(package)}
    for missing in sorted(set(ENGINES) - set(tallies)):
        print(f"{missing}: left out, package {ENGINES[missing]} is not installed")
    every, lines = cases(), []
    for group, name, body, data in every:
        source = HEAD + body + "\n"
        expected = run("opa", source, data)
        row = {"group": group, "case": name}
        for engine, tally in tallies.items():
            got = run(engine, source, data)
            row[engine] = verdict(expected, got)
            tally[row[engine]] = tally.get(row[engine], 0) + 1
            if row[engine] != "ok":
                row[f"{engine}_got"] = json.dumps(got, default=str)[:260]
        if any(row[engine] != "ok" for engine in tallies):
            row["opa"] = json.dumps(expected, default=str)[:120]
            lines.append(json.dumps(row, ensure_ascii=False))
    report.parent.mkdir(parents=True, exist_ok=True)
    report.write_text("\n".join(lines).encode("utf-8", "replace").decode() + "\n")
    print(f"{len(every)} cases, compared with opa")
    for engine, tally in tallies.items():
        print(f"  {engine:8} " + ", ".join(f"{kind} {count}" for kind, count in sorted(tally.items(), key=lambda i: -i[1])))
    print(f"{len(lines)} cases with a disagreement: {report}")


if __name__ == "__main__":
    if sys.argv[1:2] == ["--one"]:
        one(sys.argv[2])
    else:
        main(Path(sys.argv[1]).resolve())
