"""One step of a ladder: a small ruleset with one dimension at a given size, and the time of a whole `eval`.

usage: python ladder.py <ladder> <size>
Prints one JSON object. A ladder changes only its own dimension, so its steps draw time against size.
"""

import json
import os
import sys
import tempfile
import time
from pathlib import Path

from pydantic import BaseModel

from regosaga import Catalog, EvaluationError, FactType, Ruleset

LIMITS = {"timeout": 600, "max_mb": 4000}  # far above the defaults, to see what a size really costs
DEFAULT_TIMEOUT = 10  # seconds one evaluation may take by default
PACKAGE = 25  # rules a package may have
FEW = 100  # items of the ladders that do not grow them


class Prices(BaseModel):
    by_key: dict[str, int]


class AppData(BaseModel):
    prices: Prices


def emit(rule: str, body: str, value: str = "true", item: str = "") -> str:
    per_item = f', "item": {item}' if item else ""
    head = f'emit contains {{"name": "derived.app.{rule}", "rule": "{rule}", "value": {value}{per_item}}}'
    return f"{head} if {{\n{body}\n}}\n"


def sums(count: int) -> list[str]:
    """Rules that each read every item."""
    return [
        emit(f"d{n}", f"\ttotal := sum([row.qty | row := input.app.rows.items[_]; row.qty > {n % 10}])", "total")
        for n in range(count)
    ]


def rows(count: int, text: int = 0) -> dict:
    items = {f"i{n}": {"group": n, "qty": n % 10, "key": f"k{n}", "text": "x" * text} for n in range(count)}
    return {"app": {"rows": {"items": items}}}


def case(ladder: str, size: int) -> tuple[list[str], dict, dict]:
    """The rules, facts and data of one step."""
    if ladder == "items":  # 20 rules over more and more items
        return sums(20), rows(size), {}
    if ladder == "rules":  # more and more rules over 10 items
        return sums(size), rows(10), {}
    if ladder == "join":  # each item looks for its partner among all others, without a key
        rule = emit("matched", "\trow := input.app.rows.items[id]\n\tother := input.app.stock.items[_]\n"
                    "\tother.group == row.group", item="id")  # fmt: skip
        facts = rows(size)
        facts["app"]["stock"] = facts["app"]["rows"]
        return [rule], facts, {}
    if ladder == "group":  # each item counts those of its group
        body = "\trow := input.app.rows.items[id]\n\tpeers := count([1 | input.app.rows.items[o].group == row.group])"
        return [emit("peers", body, "peers", "id")], rows(size), {}
    if ladder == "data":  # 100 items look up a table of data that grows
        body = "\trow := input.app.rows.items[id]\n\tprice := data.app.prices.by_key[row.key]"
        table = {f"k{n}": n for n in range(size)}
        return [emit("price", body, "price", "id")], rows(FEW), {"app": {"prices": {"by_key": table}}}
    if ladder == "payload":  # 100 items whose text grows; size is the bytes of all texts
        body = "\trow := input.app.rows.items[id]\n\tlength := count(row.text)"
        return [emit("length", body, "length", "id")], rows(FEW, size // FEW), {}
    msg = f"unknown ladder: {ladder}"
    raise ValueError(msg)


def main(ladder: str, size: int) -> None:
    rules, facts, data = case(ladder, size)
    names = {rule.split('"')[3] for rule in rules}
    kinds = [FactType("input.app.rows"), FactType("input.app.stock")]
    catalog = Catalog([*kinds, *(FactType(name) for name in sorted(names))], [], [], {"app": AppData} if data else None)
    with tempfile.TemporaryDirectory() as folder:
        for start in range(0, len(rules), PACKAGE):
            head = f"package rules.load{start}\n\nimport rego.v1\n"
            Path(folder, f"load{start}.rego").write_text("\n".join([head, *rules[start : start + PACKAGE]]))
        try:
            figures = measured(folder, catalog, facts, data)
        except EvaluationError as error:  # a size the engine cannot do is the finding
            figures = {"note": f"**failed**: {error}"}
    print(json.dumps({"ladder": ladder, "size": size, **figures}))


def measured(folder: str, catalog: Catalog, facts: dict, data: dict) -> dict:
    began = time.perf_counter()
    ruleset = Ruleset(
        folder, catalog, data=data or None, processes=1, engine=os.environ.get("ENGINE", "regorus"), **LIMITS
    )
    ruleset.eval({}, 1)  # the rules and data are loaded with the first evaluation
    load_s = time.perf_counter() - began
    began = time.perf_counter()
    result = ruleset.eval(facts, 1)
    seconds = time.perf_counter() - began
    one, notes = seconds / max(result.rounds, 1), []
    if max(one, load_s) > DEFAULT_TIMEOUT:
        notes.append(f"over the default {DEFAULT_TIMEOUT} s an evaluation may take")
    return {"seconds": round(seconds, 3), "load_s": round(load_s, 3), "rounds": result.rounds, "note": "; ".join(notes)}


if __name__ == "__main__":
    main(sys.argv[1], int(sys.argv[2]))
