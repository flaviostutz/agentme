"""Tries to break regopy and Regorus with odd rules and inputs; `opa` says what is right.

usage: python attack.py                 every case; prints the ones where an engine disagrees with opa
needs: a Regorus wheel on PYTHONPATH and `opa` on the path

Each engine runs each case in a process of its own, so that a crash or a hang is a result too.
`regopy` is run by the library's own `child.evaluate`, with strict built-in errors.
"""

import json
import resource
import subprocess
import sys
from decimal import Decimal

from stateful_rules.adapters.connectors.rego.analyze import opa_binary

TIMEOUT_S = 20
MEMORY = 3 * 2**30
HEAD = "package rules.t.c\nimport rego.v1\n"


def one(engine: str) -> None:
    """Read {"source", "input"} and print {"ok": value of the package} or {"error": text}."""
    resource.setrlimit(resource.RLIMIT_AS, (MEMORY, MEMORY))
    case = json.loads(sys.stdin.read())
    try:
        if engine == "regopy":
            from stateful_rules.adapters.connectors.rego.child import evaluate  # noqa: PLC0415

            answer = json.loads(evaluate({"c.rego": case["source"]}, case["input"]))
            if "error" in answer:
                raise RuntimeError(answer.get("detail") or answer["error"])
            tree = answer["tree"]
        else:
            import regorus  # noqa: PLC0415

            found = regorus.Engine()
            found.add_policy("c.rego", case["source"])
            found.set_input_json(case["input"])
            tree = json.loads(found.eval_query_as_json("data.rules"), parse_float=str)
            tree = tree["result"][0]["expressions"][0]["value"]
        print(json.dumps({"ok": tree.get("t", {}).get("c", {})}))
    except BaseException as error:  # noqa: BLE001 - a panic of the Rust library is not an Exception
        print(json.dumps({"error": f"{type(error).__name__}: {' '.join(str(error).split())[:200]}"}))


def run(engine: str, source: str, data: str) -> dict:
    case = json.dumps({"source": source, "input": data})
    try:
        if engine == "opa":
            done = subprocess.run(
                [opa_binary(), "eval", "--format", "json", "--strict-builtin-errors", "--stdin-input", "-d", rego_file(source), "data.rules"],
                input=data, capture_output=True, text=True, timeout=TIMEOUT_S, check=False)  # fmt: skip
            if done.returncode:
                return {"error": " ".join((done.stderr or done.stdout).split())[:200]}
            tree = json.loads(done.stdout, parse_float=Decimal)["result"][0]["expressions"][0]["value"]
            return {"ok": tree.get("t", {}).get("c", {})}
        done = subprocess.run([sys.executable, __file__, "--one", engine], input=case, capture_output=True,
                              text=True, timeout=TIMEOUT_S, check=False)  # fmt: skip
    except subprocess.TimeoutExpired:
        return {"hang": f"no answer in {TIMEOUT_S} s"}
    if done.returncode or not done.stdout.strip():
        return {"crash": f"exit {done.returncode}: {done.stderr.strip()[-200:]}"}
    return json.loads(done.stdout.strip().splitlines()[-1], parse_float=Decimal)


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
        return "FAILS where opa answers"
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
        "to_number hex": 'to_number("0x10")', "to_number inf": 'to_number("Inf")',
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
        "semver": 'semver.compare("1.0.0-alpha", "1.0.0")', "sha256": 'crypto.sha256("ção")',
        "base64": 'base64.decode(base64.encode("é👍"))', "bad base64": 'base64.decode("!!!")', "urlquery": 'urlquery.encode("a b&c=é")',
        "json marshal": 'json.marshal({"b": {2, 1}, "a": [1.50, "é", "<>"]})', "json duplicate keys": 'json.unmarshal("{\\"a\\":1,\\"a\\":2}")',
        "json deep": 'json.unmarshal(concat("", [concat("", [x | some i in numbers.range(1, 5000); x := "["]), concat("", [x | some i in numbers.range(1, 5000); x := "]"])]))',
        "units": 'units.parse_bytes("1.5GiB")', "net contains": 'net.cidr_contains("10.0.0.0/8", "10.255.0.1")',
        "yaml bomb": 'yaml.unmarshal("a: &a [1,1,1,1,1,1,1,1,1]\\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]\\nc: [*b,*b,*b,*b,*b,*b,*b,*b,*b]")',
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
    add("collections", "duplicate input keys", "input.a", '{"a": 1, "a": 2}')
    add("collections", "deep input", "count(input)", "{\"a\":" * 2000 + "1" + "}" * 2000)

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

    add("load", "20k items", "count({k | some k, v in input.items; v > 0})", {"items": {f"i{n}": 1 for n in range(20000)}})
    add("load", "join 300x300", "count([1 | some a in input.l; some b in input.l; a == b])", {"l": list(range(300))})
    add("load", "huge string", "count(input.s)", {"s": "é" * 2_000_000})
    add("load", "range ten million", "count(numbers.range(1, 10000000))")
    add("load", "string doubling", "count(concat(input.s, [input.s | some i in numbers.range(1, 3000)]))", {"s": "x" * 100000})
    return found


def main() -> None:
    tallies: dict[str, dict[str, int]] = {"regopy": {}, "regorus": {}}
    every = cases()
    for group, name, body, data in every:
        source = HEAD + body + "\n"
        expected = run("opa", source, data)
        row = {"group": group, "case": name}
        for engine, tally in tallies.items():
            got = run(engine, source, data)
            row[engine] = verdict(expected, got)
            tally[row[engine]] = tally.get(row[engine], 0) + 1
            if row[engine] != "ok":
                row[f"{engine}_got"] = json.dumps(got, default=str)[:120]
        if row["regopy"] != "ok" or row["regorus"] != "ok":
            row["opa"] = json.dumps(expected, default=str)[:120]
            print(json.dumps(row, ensure_ascii=False), flush=True)
    print(json.dumps({"cases": len(every), **tallies}))


if __name__ == "__main__":
    if sys.argv[1:2] == ["--one"]:
        one(sys.argv[2])
    else:
        main()
