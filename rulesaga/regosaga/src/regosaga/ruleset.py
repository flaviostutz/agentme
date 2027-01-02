"""The rules module as one object: a folder of Rego rules and the catalog they are checked against."""

import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from regosaga.adapters.connectors.rego.engine import DEFAULT_ENGINE, RegoEngine
from regosaga.app.evaluation.evaluate import MAX_ROUNDS, Facts, Result, evaluate
from regosaga.app.facts.catalog import Catalog

Data = dict[str, dict[str, Any]]  # {aggregate: {name: value}}


def load_data(rules_dir: Path | str, *overrides: Mapping[str, Mapping[str, Any]]) -> Data:
    """The data files `<aggregate>/data/<name>.json` of a ruleset, each override replacing whole facts.

    Files are optional: an application may give any or all of its data itself.
    """
    data: Data = {}
    for path in sorted(Path(rules_dir).glob("*/data/*.json")):
        data.setdefault(path.parent.parent.name, {})[path.stem] = json.loads(path.read_text(encoding="utf-8"))
    for override in overrides:
        for aggregate, named in override.items():
            data.setdefault(aggregate, {}).update(named)
    return data


class Ruleset:
    """Evaluates facts with the rules of a folder. It keeps no state and does nothing but answer."""

    def __init__(  # noqa: PLR0913
        self,
        rules_dir: Path | str,
        catalog: Catalog,
        *,
        data: Mapping[str, Mapping[str, Any]] | None = None,
        processes: int = 4,
        timeout: float = 10,
        max_mb: int = 1024,
        engine: str = DEFAULT_ENGINE,
    ) -> None:
        """Load every `.rego` file below `rules_dir`; no `manifest.json` is needed.

        data: `{aggregate: {name: value}}`, read by rules as `data.<aggregate>.<name>`; see `load_data`. Nothing is
            loaded from files unless given here. Raises `InvalidFactError` unless it matches the data models.

        processes: evaluations that may run at the same time.
        timeout / max_mb: limits of one round.

        engine: what runs the rules, one of `ENGINES`.
        """
        self.catalog = catalog
        given = {aggregate: dict(named) for aggregate, named in (data or {}).items()}
        catalog.validate_data(given)
        self.engine = RegoEngine(
            rules_dir, processes=processes, timeout=timeout, max_mb=max_mb, verify=False, data=given, engine=engine
        )

    def eval(self, facts: Facts, now: int, max_rounds: int = MAX_ROUNDS) -> Result:
        """Run the rules until no fact changes; see `Result`.

        Rules are not checked here: run `lint` for that. Timers keep their start only when the earlier `timer`
        facts are given. Task facts given must be records with a `status`; those of a `Result` are wishes.

        Raises `EvaluationError` when the facts do not match the catalog, the rules fail or conflict, or nothing
        settles in `max_rounds`.
        """
        return evaluate(self.engine, self.catalog, facts, now, max_rounds)
