"""The same rules evaluated by the `opa` binary, to compare with regopy while linting."""

import json
from pathlib import Path
from typing import Any

from regosaga.adapters.connectors.rego.engine import collect, rule_files
from regosaga.adapters.connectors.rego.opa import opa_tree
from regosaga.app.evaluation.ports import Evaluation


class OpaReference:
    """A ruleset evaluated by one `opa eval` per call: too slow to run sessions with."""

    def __init__(self, rules_dir: Path | str, packages: list[str], data: dict[str, Any] | None = None) -> None:
        self.files = rule_files(Path(rules_dir))
        self.packages = packages
        self.data = data or {}

    def evaluate(self, facts: dict[str, Any]) -> Evaluation:
        """Evaluate every rules package with the facts as `input`."""
        tree = opa_tree(self.files, json.dumps(self.data), json.dumps(facts), None, None)
        return collect(tree, self.packages)
