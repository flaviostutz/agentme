"""200 finance and engineering rules, each run by itself on every engine over many sets of facts, against `opa`.

usage: python suite.py <report file>     a rule works on an engine when every set of facts gives `opa`'s outputs

A rule is run with only the helpers it needs, so that one construct an engine cannot take does not hide the other
rules of its file. Facts are generated with a fixed seed.
"""

import json
import math
import os
import random
import re
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from importlib.util import find_spec
from pathlib import Path

from attack import ENGINES, TIMEOUT_S, as_the_library_writes, canon, run
from suite_facts import FACTS

FACT_SETS = 15
RULES_DIR = Path(__file__).parent / "suite"


def split(source: str) -> tuple[str, list[str], list[str]]:
    """The head, helpers and rules of a file, whose blocks are separated by blank lines."""
    blocks = [b.strip() for b in source.split("\n\n") if b.strip()]
    rules = [b for b in blocks if re.match(r"(emit|task) contains", b)]
    helpers = [b for b in blocks[1:] if b not in rules and not b.startswith("import")]
    return f"{blocks[0]}\n\nimport rego.v1", helpers, rules


def alone(head: str, helpers: list[str], rule: str) -> str:
    """A package with one rule and the helpers it reaches."""
    by_name: dict[str, list[str]] = {}
    for block in helpers:
        name = re.match(r"(?:default )?(\w+)", block)[1]
        by_name.setdefault(name, []).append(block)
    needed, seen = [rule], set()
    for block in needed:  # grows while it is walked
        for name in by_name:
            if name not in seen and re.search(rf"\b{name}\b(?!\s*:(?!=))", re.sub(r'"[^"]*"', '""', block)):
                seen.add(name)
                needed += by_name[name]
    return "\n\n".join([head, *[b for b in helpers if b in needed], rule]) + "\n"


def batch(engine: str) -> None:
    """Read {"source", "inputs"} and print one {"ok": package} or {"error": text} for each input."""
    case = json.loads(sys.stdin.read())
    source, answers = case["source"], []
    try:
        if engine == "regopy":
            from rulesaga.adapters.connectors.rego.child import evaluate  # noqa: PLC0415

            def answer(data):
                found = json.loads(evaluate({"c.rego": source}, data))
                if "error" in found:
                    raise RuntimeError(found.get("detail") or found["error"])
                return found["tree"].get("t", {}).get("c", {})
        elif engine == "regorus":
            import regorus  # noqa: PLC0415

            compiled = regorus.Engine()
            compiled.add_policy("c.rego", source)

            def answer(data):
                compiled.set_input_json(data)
                tree = json.loads(compiled.eval_query_as_json("data.rules"))["result"][0]["expressions"][0]["value"]
                return tree.get("t", {}).get("c", {})
        else:
            from wasm import Wasm  # noqa: PLC0415

            work = Path(tempfile.mkdtemp())
            (work / "c.rego").write_text(source)
            kind = "task" if "\ntask contains" in source else "emit"
            (work / "entry.rego").write_text(
                f'package entry\nimport rego.v1\nt := {{"c": {{"{kind}": data.rules.t.c.{kind}}}}}\n'
            )
            compiled = Wasm([work / "c.rego", work / "entry.rego"], work, "entry")

            def answer(data):
                return compiled.evaluate(data).get("t", {}).get("c", {})

        for data in case["inputs"]:
            try:
                answers.append({"ok": answer(data)})
            except BaseException as error:  # noqa: BLE001 - a panic of a Rust library is not an Exception
                answers.append({"error": f"{type(error).__name__}: {' '.join(str(error).split())[:200]}"})
    except BaseException as error:  # noqa: BLE001
        answers = [{"error": f"{type(error).__name__}: {' '.join(str(error).split())[:200]}"}] * len(case["inputs"])
    print(json.dumps(answers))


def answers_of(engine: str, source: str, inputs: list[str]) -> list[dict]:
    if engine == "opa":
        return [run("opa", source, data) for data in inputs]
    try:
        done = subprocess.run([sys.executable, __file__, "--batch", engine], capture_output=True, text=True,
                              input=json.dumps({"source": source, "inputs": inputs}), timeout=TIMEOUT_S * 3, check=False)  # fmt: skip
    except subprocess.TimeoutExpired:
        return [{"error": "hang: no answer in time"}] * len(inputs)
    if done.returncode or not done.stdout.strip():
        return [{"error": f"crash: exit {done.returncode}: {done.stderr.strip()[-200:]}"}] * len(inputs)
    return json.loads(done.stdout.strip().splitlines()[-1])


def outputs(answer: dict) -> list:
    found = [o for kind in ("emit", "task") for o in answer["ok"].get(kind, [])]
    return sorted(found, key=lambda o: json.dumps(o, sort_keys=True))


def close(a, b) -> bool:
    """Equal but for the last digits of floating point numbers."""
    if isinstance(a, float) or isinstance(b, float):
        return isinstance(a, (int, float)) and isinstance(b, (int, float)) and math.isclose(a, b, rel_tol=1e-12)
    if isinstance(a, dict):
        return isinstance(b, dict) and a.keys() == b.keys() and all(close(a[k], b[k]) for k in a)
    if isinstance(a, list):
        return isinstance(b, list) and len(a) == len(b) and all(map(close, a, b))
    return a == b


def verdict(expected: list[dict], got: list[dict]) -> tuple[str, dict]:
    """The worst outcome over the sets of facts, and the first example of it."""
    worst, example = "works", {}
    rank = ["works", "last digit", "needs host built-in", "wrong", "fails"]
    for number, (right, found) in enumerate(zip(expected, got, strict=True)):
        if "ok" not in found:
            kind = "needs host built-in" if "host would have to provide" in found["error"] else "fails"
            detail = {"error": found["error"]}
        elif canon(outputs(right)) == canon(outputs(found)):
            continue
        else:
            kind = "last digit" if close(outputs(right), outputs(found)) else "wrong"
            differ = [o for o in outputs(right) if o not in outputs(found)][:2]
            detail = {"opa only": differ, "engine only": [o for o in outputs(found) if o not in outputs(right)][:2]}
        if rank.index(kind) > rank.index(worst):
            worst, example = kind, {"facts": number, **detail}
    return worst, example


def as_facts(made: dict) -> dict:
    return {"facts": {"input": {"d": {name: {"value": value} for name, value in made.items()}}}}


def main(report: Path) -> None:
    engines = [name for name, package in ENGINES.items() if find_spec(package)]
    jobs = []
    for file in sorted(RULES_DIR.glob("*.rego")):
        head, helpers, rules = split(file.read_text())
        dice = random.Random(file.stem)
        inputs = [as_the_library_writes(json.dumps(as_facts(FACTS[file.stem](dice))))
                  for _ in range(FACT_SETS)]  # fmt: skip
        for rule in rules:
            name = re.search(r'"rule": "([^"]+)"', rule)[1]
            jobs.append((file.stem, name, alone(head, helpers, rule), inputs))

    def one(job):
        package, name, source, inputs = job
        expected = answers_of("opa", source, inputs)
        broken = next((e for e in expected if "ok" not in e), None)
        if broken:
            return {"package": package, "rule": name, "broken": broken}
        row = {"package": package, "rule": name, "fired": sum(bool(outputs(e)) for e in expected)}
        for engine in engines:
            row[engine], example = verdict(expected, answers_of(engine, source, inputs))
            if example:
                row[f"{engine}_example"] = example
        return row

    with ThreadPoolExecutor(os.cpu_count() or 1) as pool:
        rows = list(pool.map(one, jobs))
    report.parent.mkdir(parents=True, exist_ok=True)
    text = "".join(json.dumps(row, ensure_ascii=False, default=str) + "\n" for row in rows)
    report.write_text(text.encode("utf-8", "replace").decode())

    broken = [row for row in rows if "broken" in row]
    for row in broken:
        print(f"opa gave no answer for {row['rule']}: {row['broken']}")
    silent = [row["rule"] for row in rows if row.get("fired") == 0]
    print(f"{len(rows)} rules, {FACT_SETS} sets of facts each, compared with opa; never fired: {silent or 'none'}")
    good = [row for row in rows if "broken" not in row]
    for engine in engines:
        tally: dict[str, int] = {}
        for row in good:
            tally[row[engine]] = tally.get(row[engine], 0) + 1
        print(f"  {engine:8} " + ", ".join(f"{kind} {count}" for kind, count in sorted(tally.items(), key=lambda i: -i[1])))
    for package in sorted({row["package"] for row in rows}):
        counts = [f"{e} {sum(r[e] == 'works' for r in good if r['package'] == package)}" for e in engines]
        print(f"  {package:26} works: {', '.join(counts)}")
    print(f"details: {report}")
    if broken or silent:
        sys.exit("the rules or the facts of the suite need fixing")


if __name__ == "__main__":
    if sys.argv[1:2] == ["--batch"]:
        batch(sys.argv[2])
    else:
        main(Path(sys.argv[1]).resolve())
