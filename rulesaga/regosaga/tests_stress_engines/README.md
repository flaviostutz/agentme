# Rules engine attack test

Odd rules and inputs thrown at every Rego engine we may run, with `opa eval` as the reference. Run it when the engine,
the way facts are sent to it, or a version of one of these libraries changes.

```sh
make test-stress-engines          # from rulesaga/; a few minutes
make -C regosaga/tests_stress_engines regorus   # once, to include Regorus; needs cargo and git
```

It runs the attack cases, the normal rules, the 200-rule suite and the known bugs. The reports are `.tmp/test-stress-engines/report.jsonl` (cases) and
`normal.jsonl` (normal rules): one line for each difference from `opa`, with both answers. `suite.jsonl` has one line
for each rule of the suite. Totals are printed. The command does not fail on disagreements: compare them with the figures below.

| Engine | What it is | Needed |
|---|---|---|
| `regopy` | what the library runs today, called through its `child.evaluate` | installed with the project |
| `regorus` | Microsoft's engine in Rust | the `regorus` target; left out otherwise |
| `wasm` | rules compiled by `opa build -t wasm`, run by `wasmtime` through [wasm.py](wasm.py) | installed by the target |

The cases are in [attack.py](attack.py): numbers, strings, built-ins, time, collections, language features, errors,
unusual input shapes and text in several languages. Add a case there for every engine bug you meet.

[normal.py](normal.py) runs ordinary looking business rules, in [normal/](normal/), over 40 generated sets of facts
each, and compares their `emit` and `task` outputs by rule. The rules stay within what the rules policy allows and are
not written around engine bugs: do not change them to make an engine pass.

| Rule set | What it does |
|---|---|
| [lending](normal/lending.rego) | loan eligibility, affordability, pricing and next step |
| [fulfilment](normal/fulfilment.rego) | order totals, discounts, stock and shipments |
| [claims](normal/claims.rego) | insurance coverage, payout, fraud signals and routing |
| [billing](normal/billing.rego) | seat and usage invoice, overdue stages and suspension |

[suite.py](suite.py) runs 200 finance and engineering rules, in [suite/](suite/) (10 files of 20), over 15 sets of facts
each from [suite_facts.py](suite_facts.py). Each rule runs alone with the helpers it needs, so one construct an engine
cannot take does not hide the rest. A rule **works** when every set of facts gives `opa`'s outputs. `opa` is the
reference: the outputs were not checked by hand against expected values.

## Results on 2026-12-31

230 cases; `regopy` 1.5.2, Regorus commit `a44ae53`, `wasmtime` 51.0.0, `opa` 1.23.3.

| Compared with `opa` | `regopy` | `regorus` | `wasm` |
|---|---|---|---|
| Same | 179 | 199 | 171 |
| Wrong value | 23 | 18 | 2 |
| Fails where `opa` answers | 16 | 9 | 1 |
| Answers where `opa` fails | 7 | 3 | 17 |
| Same items, other order | 3 | 1 | 5 |
| Hangs | 2 | 0 | 0 |
| Needs a built-in written in Python | 0 | 0 | 34 |

Some cases are deliberately invalid or obscure, and `opa` itself fails oddly on `to_number("+1")`: read the totals as a
guide, not a score.

What matters most for business rules:

- **`regopy`:** `min`, `max` and `sort` order numbers as text, so `min([9, 10])` is 10. `time.parse_rfc3339_ns` does
  not read the `Z` suffix, `\p{L}` regexes fail and `sprintf` does not know `%q`. Text compares as lower than numbers, `upper` and `lower` mishandle accented letters, `object.union`
  does not merge nested objects. `every` and some `some k, v in` forms fail, which the policy forbids. A catastrophic
  regex, or `replace` with an empty pattern, runs until the time limit.
- **`regorus`:** decimals are floating point, so `0.1 + 0.2 == 0.3` is false, and `count` of an emoji is 2. Input nested
  more than 32 levels fails.
- **`wasm`:** a failing built-in silently drops its rule instead of failing the evaluation. `opa build -t wasm -e rules`
  refuses a package in which a function reads a rule, so a whole package is compiled through an entry rule.

### Normal rules

Sets of facts, of 40, with the same `emit` and `task` outputs as `opa`.

| Rule set | `regopy` | `regorus` | `wasm` |
|---|---|---|---|
| lending | 40 | 40 | 40 |
| fulfilment | 0, fails | 40 | 40 |
| claims | 6 | 40 | needs `sprintf` |
| billing | 0, fails | 40 | needs two `time` built-ins |

Causes of the `regopy` differences:

- **claims:** `min` and `max` of numbers, `%q` in `sprintf`, and the last digit of a division.
- **fulfilment:** `\p{Lu}` in a regex fails every evaluation. With that rule left out, `object.union` drops the nested
  discounts that were not overridden, and `upper` misses accented letters.
- **billing:** timestamps ending in `Z` fail every evaluation. With `+00:00` instead, only `lower` on accented text
  differs.

### 200-rule suite

| Rules of 200 | `regopy` | `regorus` | `wasm` |
|---|---|---|---|
| Works | 108 | 156 | 152 |
| Differs only in the last digit of a decimal | 32 | 27 | 12 |
| Wrong value | 40 | 13 | 3 |
| Fails | 20 | 4 | 0 |
| Needs a built-in written in Python | 0 | 0 | 33 |

- **`regopy`** (60 wrong or failing), by the construct in the rule; 9 rules use more than one: `min`, `max` or `sort`
  of numbers 39, timestamps ending in `Z` 13, `\p{L}` 1, `semver.compare` 1, a zero remainder 1 (printed as `00`, which
  makes the whole answer unreadable), decimal precision or `sprintf` 5.
- **`regorus`** (17): in engineering rules, decimals on a limit, so `25.05 - 25 <= 0.05` is false and parts and lots
  are judged differently (most of the wrong values). Fails on a comprehension that reuses a variable name of its rule,
  on an object holding an undefined function result, and on `\p{L}` with a repetition (size limit).
- **`wasm`:** the 3 wrong values are decimals rounded on a boundary.
- **`opa`** itself prints `%!f(int64=03)%` for `sprintf("%.2f%%", [x])` when `x` is a whole number (`sre.page`).

Rego has no power, square root or logarithm, so compound interest, annuities and standard deviation cannot be written
as rules: compute them in a task or a fact.

## Known bugs

[known.py](known.py) holds a probe for each, with the right answer, and `make test-stress-engines` reports which still
show, in `known.jsonl`. It **fails** when a bug listed here no longer shows or a bug of the script is not listed here:
update both. Add every new engine bug to both.

### `regopy` (what the library runs today)

| Bug | Probe | Right answer |
|---|---|---|
| `min` orders numbers as text | `min([9, 10])` | `9` |
| `max` orders numbers as text | `max([100, 20, 3])` | `100` |
| `sort` orders numbers as text | `sort([10, 9, 100])` | `[9, 10, 100]` |
| text compares as lower than numbers | `"5" > 5` | `true` |
| mixed types sort in the wrong order | `sort([1, "a", null])` | `[null, 1, "a"]` |
| `max([]) > 0` is false instead of undefined | `max([]) > 0` | undefined |
| `object.union` does not merge nested objects | `object.union({"a": {"x": 1}}, {"a": {"y": 2}})` | `{"a": {"x": 1, "y": 2}}` |
| `semver.compare` orders versions wrongly | `semver.compare("10.0.0", "2.0.0")` | `1` |
| quotes and backslashes in input are not decoded | `count(input.s) with input {"s": "a\"b"}` | `3` |
| escaped non-ASCII text in input is not decoded | `input.s == "é" with input {"s": "\u00e9"}` | `true` |
| `upper` misses accented letters | `upper("é")` | `"É"` |
| `sprintf` prints `%q` as it is | `sprintf("%q", ["a"])` | `"\"a\""` |
| `format_int` of a negative number in hex is wrong | `format_int(-255, 16)` | `"-ff"` |
| `concat` of a set is not sorted | `concat(",", {"b", "a", "c"})` | `"a,b,c"` |
| `walk` returns another order | `[p \| walk({"b": 2, "a": 2}, [p, v]); v == 2]` | `[["a"], ["b"]]` |
| `urlquery.encode` encodes a space differently | `urlquery.encode("a b")` | `"a+b"` |
| `json.marshal` does not escape `<` and `>` | `json.marshal("<>")` | `"\"\\u003c\\u003e\""` |
| large numbers are written differently as text | `sprintf("%v", [1000000.0])` | `"1e+06"` |
| number keys that collide as text keep the other value | `{1: "a", "1": "b"}` | `{"1": "b"}` |
| a zero remainder can be printed as `00`, unreadable | `[30000 % 10000, 100000 % 10000]` | `[0, 0]` |
| timestamps ending in `Z` cannot be parsed | `time.parse_rfc3339_ns("2026-12-01T09:30:00Z")` | `1796117400000000000` |
| `\p{L}` regexes fail | `regex.match("^\\p{L}+$", "abc")` | `true` |
| `net.cidr_contains` fails | `net.cidr_contains("10.0.0.0/8", "10.1.1.1")` | `true` |
| `sprintf` fails on very large numbers | `sprintf("%d", [100000000000000000000])` | `"100000000000000000000"` |
| `every` fails | `r if every x in [1] { x > 0 }` | `true` |
| `some k, v in` fails inside comprehensions | `[k \| some k, _ in {"a": 1}]` | `["a"]` |
| `replace` with an empty pattern hangs | `replace("aaa", "", "-")` | `"-a-a-a-"` |
| a backtracking regex hangs | `regex.match("^(a+)+$", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa…` | `false` |
| `to_number` accepts hex | `to_number("0x10")` | an error |
| `to_number` accepts padded text | `to_number(" 1 ")` | an error |
| regex lookahead is accepted | `regex.match("a(?=b)", "ab")` | an error |
| `sum` of text is accepted | `sum(["a"])` | an error |
| an index out of range is accepted | `[1, 2][5]` | an error |
| an unsafe `_` under `not` is accepted | `r if not input.a[_] == 9 with input {"a": [1]}` | an error |

### `regorus`

| Bug | Probe | Right answer |
|---|---|---|
| decimals are floating point | `input.a + input.b == 0.3 with input {"a": 0.1, "b": 0.2}` | `true` |
| a limit check on decimals flips | `25.05 - 25 <= 0.05` | `true` |
| integers beyond 64 bits lose precision | `input.n with input {"n": 18446744073709551617}` | `18446744073709551617` |
| long products lose precision | `123456789012345678 * 987654321098765432` | `121932631137021794322511812221002896` |
| `count` of an emoji is 2 | `count("😀")` | `1` |
| `upper("ß")` gives `SS` | `upper("ß")` | `"ß"` |
| `lower("İ")` differs | `lower("İ")` | `"i"` |
| `time.add_date` from a month end differs | `time.date(time.add_date(1769817600000000000, 0, 1, 0))` | `[2026, 3, 3]` |
| `json.marshal` does not escape `<` and `>` | `json.marshal("<>")` | `"\"\\u003c\\u003e\""` |
| large numbers are written differently as text | `sprintf("%v", [1000000.0])` | `"1e+06"` |
| some mixed types compare differently | `{"a": 1} < {1}` | `true` |
| nested values sort differently | `sort([{1}, {"a": 1}])` | `[{"a": 1}, [1]]` |
| `crypto.sha256` is missing from the build | `count(crypto.sha256("a"))` | `64` |
| a comprehension that reuses a variable name fails | `f(e) := e; r contains n if { some e in [1]; p := f(e); n := …` | `[1]` |
| an object holding an undefined function result fails | `f(x) := 1 / x if x > 0; r contains [x, f(x)] if { some x in [0, 2] }` | `[[2, 0.5]]` |
| `some x in` over a string fails | `[c \| some c in "ab"]` | `[]` |
| `\p{L}` with a repetition exceeds a size limit | ``regex.match(`^[\p{L}0-9 -]{3,}$`, "abc")`` | `true` |
| input nested over 32 levels fails | `count(input) with input {"a":{"a":{"a":{"a":…` | `1` |
| `1e400` fails | `1e400 > 0` | `true` |
| `sprintf` with a missing argument fails | `count(sprintf("%s %s", ["a"])) > 0` | `true` |
| `to_number` accepts padded text | `to_number(" 1 ")` | an error |
| an index out of range is accepted | `[1, 2][5]` | an error |
| an unsafe `_` under `not` is accepted | `r if not input.a[_] == 9 with input {"a": [1]}` | an error |

### WASM (`opa build -t wasm`)

| Bug | Probe | Right answer |
|---|---|---|
| divide by zero drops the rule silently | `1 / input.z with input {"z": 0}` | an error |
| a bad regex drops the rule silently | `regex.match("(", "a")` | an error |
| bad JSON drops the rule silently | `json.unmarshal("{")` | an error |
| bad base64 drops the rule silently | `base64.decode("!!!")` | an error |
| an invalid `to_number` drops the rule silently | `to_number("0x10")` | an error |
| an error inside a comprehension is swallowed | `count([1 \| 1 / input.z > 0]) with input {"z": 0}` | an error |
| sets come back in another order | `{v \| some v in [10, 2, 33, 4, 5, 0]}` | `[0, 2, 4, 5, 10, 33]` |
| `concat` of a set is not sorted | `concat(",", {"b", "a", "c"})` | `"a,b,c"` |
| `json.marshal` differs | `json.marshal("<>")` | `"\"\\u003c\\u003e\""` |
| `sprintf` must be written by the host | `sprintf("%d", [1])` | `"1"` |
| `time` functions must be written by the host | `time.parse_rfc3339_ns("2026-12-01T09:30:00Z")` | `1796117400000000000` |
| `crypto.sha256` must be written by the host | `count(crypto.sha256("a"))` | `64` |
| a package where a function reads a rule does not compile | `a := 1; f(x) := x + a; r := f(1)` | `2` |
| a `not` inside a function does not compile | `f(l) if not has_bad(l); has_bad(l) if { some x in l; x <= 0 …` | `[]` |

### `opa` (the reference of the other tests)

| Bug | Probe | Right answer |
|---|---|---|
| division is inexact on a boundary | `floor((1 - (6000 / (200000 * (1 - 0.995)))) * 100)` | `-500` |
| rounding a decimal half goes down | `round((1.0245 - 1) * 1000)` | `25` |
| `sprintf("%.2f")` of a whole number prints `%!f` | `sprintf("%.2f", [3])` | `"3.00"` |
| a missing `sprintf` argument is not an error | `sprintf("%s %s", ["a"])` | an error |
| `to_number("+1")` gives an internal JSON error | `to_number("+1")` | `1` |

### Not tested by the script

Measured or found while building these tests; they need scale or a build to show.

| Engine | Weak point |
|---|---|
| `regopy` | about 11 s at 5,000 rules, and time grows with the square of the number of items |
| `regopy` | never frees memory when loaded after the Temporal SDK, so the library runs it in a child process |
| `regorus` | the VM mode fails on large rule sets (25,000 instructions, 256 source files) |
| `regorus` | not on PyPI: it has to be built from source |
| `wasm` | about 186 MB per instance at 5,000 rules |
| `wasm` | the test host has no time or memory limit: a real one needs both |
| `opa` | a separate process: about 0.9 s a run of the binary at 5,000 rules, 73 ms as a server |

Timeouts of the harness are 20 seconds a case. Memory and size abuse are left out on purpose: see
[test-stress-huge](../tests_stress_huge/README.md) for scale.
