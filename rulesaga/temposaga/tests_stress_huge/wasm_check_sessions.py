"""Do event scenarios give the same results as WASM as on regopy?

usage: python wasm_check_sessions.py <catalog module>:<attr> <rules folder> <tests folder>
needs: `wasmtime` on PYTHONPATH and `opa` on the path
"""

import importlib
import json
import sys
import tempfile
from pathlib import Path

from wasm_check import WasmRules

from regosaga.adapters.connectors.rego import engine as rego
from regosaga.app.evaluation.coverage import check_scenarios
from temposaga.app.graph.lint import differences, replay


def scenarios(catalog_name: str, rules: Path, tests: Path) -> None:
    sys.path.insert(0, str(rules.parent))
    module, attribute = catalog_name.split(":")
    catalog = getattr(importlib.import_module(module), attribute)
    found = {str(p.relative_to(tests)): json.loads(p.read_text()) for p in sorted(tests.rglob("*.json"))}
    with tempfile.TemporaryDirectory() as work:
        wasm = WasmRules(rules, Path(work))
        run = lambda folder: rego.RegoEngine(folder, processes=1, verify=False, engine="regopy")  # noqa: E731
        apart = check_scenarios(catalog, (run, lambda _: wasm), str(rules), found, {}, replay)
        compared = wasm.evaluations
        wrong = [f"{name}: {d}" for name, s in found.items() for d in differences(catalog, wasm, s)]
    print(json.dumps({"scenarios": len(found), "evaluations_compared": compared,
                      "output_differences": apart[:5], "wasm_unmet_expectations": wrong[:5]}))  # fmt: skip


if __name__ == "__main__":
    scenarios(sys.argv[1], Path(sys.argv[2]).resolve(), Path(sys.argv[3]).resolve())
