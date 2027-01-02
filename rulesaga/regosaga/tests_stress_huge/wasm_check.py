"""Do failing built-ins behave as WASM as they do on regopy?

usage: python wasm_check.py               built-ins that fail, on regopy, opa, WASM and Regorus
needs: `wasmtime` on PYTHONPATH and `opa` on the path
"""

import json
import tempfile
from pathlib import Path

from engines import Regorus, Wasm

from regosaga.adapters.connectors.rego import engine as rego
from regosaga.adapters.connectors.rego.reference import OpaReference


class WasmRules:
    """The rules of one folder as a `RulesEngine` that runs them as WASM."""

    def __init__(self, folder: Path, work: Path) -> None:
        loaded = rego.RegoEngine(folder, processes=1, verify=False, engine="regopy")
        self.packages, self.depends_on = loaded.packages, loaded.depends_on
        self.wasm = Wasm(rego.rule_files(folder), work)
        self.evaluations = 0

    def evaluate(self, facts):
        self.evaluations += 1
        return rego.collect(self.wasm.evaluate(json.dumps(facts)), self.packages)


# an expression over the input that regopy refuses or that a party's data can break
CASES = {
    "division by zero": "1 / input.zero > 0",
    "to_number of text": "to_number(input.text) > 0",
    "upper of a number": 'upper(input.zero) != ""',
    "count of a number": "count(input.zero) > 0",
    "invalid regex": 'regex.match(input.pattern, "a")',
    "invalid json": "json.unmarshal(input.text)",
    "bad date": "time.parse_rfc3339_ns(input.text) > 0",
    "text from sprintf": 'sprintf("%d", [input.zero]) == "0"',
    "two values for one name": "conflict > 0",
}
EXTRA = "conflict := 1 if input.zero == 0\nconflict := 2 if input.zero >= 0\n"


class RegorusRules:
    def __init__(self, folder: Path) -> None:
        self.engine = Regorus(rego.rule_files(folder), folder)

    def evaluate(self, facts):
        return rego.collect(self.engine.evaluate(json.dumps(facts)), ["rules.a.b"])


def errors() -> None:
    facts = {"zero": 0, "text": "abc", "pattern": "("}
    for label, expression in CASES.items():
        with tempfile.TemporaryDirectory() as folder, tempfile.TemporaryDirectory() as work:
            out = 'emit contains {{"name": "derived.app.x", "rule": "{}"}} if {}\n'
            source = "package rules.a.b\nimport rego.v1\n" + EXTRA * ("conflict" in expression)
            source += out.format("healthy", "input.zero == 0") + out.format("broken", "{ " + expression + " }")
            (Path(folder) / "b.rego").write_text(source)
            row = {"case": label}
            engines = {
                "regopy": lambda: rego.RegoEngine(folder, processes=1, verify=False, engine="regopy"),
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
                    row[name] = (
                        "needs host built-ins: " + text.split("provide: ")[1] if "host would" in text else "error"
                    )
            print(json.dumps(row), flush=True)


if __name__ == "__main__":
    errors()
