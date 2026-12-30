"""The same rules evaluated by the `opa` binary, to compare with regopy while linting."""

import json
import subprocess
from pathlib import Path
from typing import Any

from stateful_rules.adapters.connectors.rego.analyze import opa_binary
from stateful_rules.adapters.connectors.rego.engine import LIB_DIR, collect, rule_files
from stateful_rules.app.evaluation.ports import Evaluation, EvaluationError


class OpaReference:
    """A ruleset evaluated by one `opa eval` per call: too slow to run sessions with."""

    def __init__(self, rules_dir: Path | str, packages: list[str]) -> None:
        self.files = [*rule_files(LIB_DIR), *rule_files(Path(rules_dir))]
        self.packages = packages

    def evaluate(self, facts: dict[str, Any]) -> Evaluation:
        """Evaluate every rules package against `input.facts`."""
        data = [part for path in self.files for part in ("-d", str(path))]
        command = [opa_binary(), "eval", "--format", "json", "--strict-builtin-errors", "--stdin-input", *data]
        done = subprocess.run(  # noqa: S603 - fixed arguments, no shell
            [*command, "data.rules"], input=json.dumps({"facts": facts}), capture_output=True, text=True, check=False
        )
        if done.returncode:
            msg = f"opa eval failed: {(done.stderr.strip() or done.stdout.strip())[:300]}"
            raise EvaluationError(msg)
        return collect(json.loads(done.stdout)["result"][0]["expressions"][0]["value"], self.packages)
