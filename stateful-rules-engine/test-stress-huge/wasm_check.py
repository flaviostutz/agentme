"""Do the rules give the same results as WASM as on regopy?

usage: python wasm_check.py scenarios <catalog module>:<attr> <rules folder> <tests folder>
       python wasm_check.py errors            built-ins that fail, on regopy, opa, WASM and Regorus
needs: `wasmtime` on PYTHONPATH and `opa` on the path
"""

import importlib
import json
import sys
import tempfile
from pathlib import Path

from engines import Regorus, Wasm

from stateful_rules.adapters.cli.__main__ import _differences
from stateful_rules.adapters.connectors.rego import engine as rego
from stateful_rules.adapters.connectors.rego.reference import OpaReference
from stateful_rules.app.evaluation.coverage import check_scenarios
from stateful_rules.app.evaluation.processor import Processor


class WasmRules:
    """The rules of one folder as a `RulesEngine` that runs them as WASM."""

    def __init__(self, folder: Path, work: Path) -> None:
        loaded = rego.RegoEngine(folder, processes=1, verify=False)
        self.packages, self.depends_on = loaded.packages, loaded.depends_on
        self.wasm = Wasm([*rego.rule_files(rego.LIB_DIR), *rego.rule_files(folder)], work)
        self.evaluations = 0

    def evaluate(self, facts):
        self.evaluations += 1
        return rego.collect(self.wasm.evaluate(json.dumps({"facts": facts})), self.packages)


def scenarios(catalog_name: str, rules: Path, tests: Path) -> None:
    sys.path.insert(0, str(rules.parent))
    module, attribute = catalog_name.split(":")
    catalog = getattr(importlib.import_module(module), attribute)
    found = {str(p.relative_to(tests)): json.loads(p.read_text()) for p in sorted(tests.rglob("*.json"))}
    with tempfile.TemporaryDirectory() as work:
        wasm = WasmRules(rules, Path(work))
        run = lambda folder: rego.RegoEngine(folder, processes=1, verify=False)  # noqa: E731
        apart = check_scenarios(catalog, (run, lambda _: wasm), str(rules), found, {})
        compared = wasm.evaluations
        wrong = [f"{name}: {d}" for name, s in found.items() for d in _differences(Processor(catalog, wasm), s)]
    print(json.dumps({"scenarios": len(found), "evaluations_compared": compared,
                      "output_differences": apart[:5], "wasm_unmet_expectations": wrong[:5]}))  # fmt: skip


# an expression over the input that regopy refuses or that a party's data can break
CASES = {
    "division by zero": "1 / input.facts.zero > 0",
    "to_number of text": 'to_number(input.facts.text) > 0',
    "upper of a number": 'upper(input.facts.zero) != ""',
    "count of a number": "count(input.facts.zero) > 0",
    "invalid regex": 'regex.match(input.facts.pattern, "a")',
    "invalid json": "json.unmarshal(input.facts.text)",
    "bad date": 'time.parse_rfc3339_ns(input.facts.text) > 0',
    "text from sprintf": 'sprintf("%d", [input.facts.zero]) == "0"',
    "two values for one name": "conflict > 0",
}
EXTRA = "conflict := 1 if input.facts.zero == 0\nconflict := 2 if input.facts.zero >= 0\n"


class RegorusRules:
    def __init__(self, folder: Path) -> None:
        self.engine = Regorus([*rego.rule_files(rego.LIB_DIR), *rego.rule_files(folder)], folder)

    def evaluate(self, facts):
        return rego.collect(self.engine.evaluate(json.dumps({"facts": facts})), ["rules.a.b"])


def errors() -> None:
    facts = {"zero": 0, "text": "abc", "pattern": "("}
    for label, expression in CASES.items():
        with tempfile.TemporaryDirectory() as folder, tempfile.TemporaryDirectory() as work:
            out = 'emit contains {{"name": "derived.app.x", "rule": "{}"}} if {}\n'
            source = "package rules.a.b\nimport rego.v1\n" + EXTRA * ("conflict" in expression)
            source += out.format("healthy", "input.facts.zero == 0") + out.format("broken", "{ " + expression + " }")
            (Path(folder) / "b.rego").write_text(source)
            row = {"case": label}
            engines = {
                "regopy": lambda: rego.RegoEngine(folder, processes=1, verify=False),
                "opa": lambda: OpaReference(folder, ["rules.a.b"]),
                "wasm": lambda: WasmRules(Path(folder), Path(work)),
                "regorus": lambda: RegorusRules(Path(folder)),
            }
            for name, make in engines.items():
                try:
                    emits = make().evaluate(facts).emits
                    row[name] = "outputs " + ",".join(sorted(e["rule"] for e in emits))
                except Exception as error:  # noqa: BLE001 - the answer being compared
                    text = " ".join(str(error).split())
                    row[name] = "needs host built-ins: " + text.split("provide: ")[1] if "host would" in text else "error"
            print(json.dumps(row), flush=True)


if __name__ == "__main__":
    if sys.argv[1] == "errors":
        errors()
    else:
        scenarios(sys.argv[2], Path(sys.argv[3]).resolve(), Path(sys.argv[4]).resolve())
