"""Ordinary looking business rules, evaluated over many sets of facts by every engine, against `opa`.

usage: python normal.py <report file>     outputs are compared rule by rule; `emit` and `task` are what counts

Facts are generated with a fixed seed, so every run evaluates the same ones.
"""

import json
import random
import sys
from importlib.util import find_spec
from pathlib import Path

from attack import ENGINES, as_the_library_writes, canon, run

FACT_SETS = 40
NAMES = ["Ana Souza", "João Conceição", "Zoë Müller", "Liam O'Brien", "Mia Chen", "Íris Gonçalves", "Noah Smith"]
CITIES = ["São Paulo", "Lisboa", "Zürich", "Boston", "Århus", "Recife", "porto alegre"]


def money(dice: random.Random, low: int, high: int) -> int:
    """An amount in minor units, sometimes a round one."""
    value = dice.randint(low, high)
    return value // 10000 * 10000 if dice.random() < 0.3 else value


def email(dice: random.Random, name: str) -> str:
    domain = dice.choice(["Example.com", "mail.example.org", "corp.example.net", "invalid"])
    return f"{name.split()[0]}.{dice.randint(1, 99)}@{domain}"


def lending(dice: random.Random) -> dict:
    documents = ["id", "payslip", "tax_return", "address", "bank_statement"]
    applicants = {}
    for n in range(dice.randint(1, 3)):
        name = dice.choice(NAMES)
        applicants[f"p{n}"] = {
            "name": name, "email": email(dice, name), "document": f"D{dice.randint(1, 30):03}",
            "age": dice.choice([17, 25, 33, 47, 61, 72]), "score": dice.randint(500, 850),
            "monthly_income": money(dice, 150000, 2500000), "employment": dice.choice(["employed", "self"]),
            "documents": dice.sample(documents, dice.randint(2, 5)),
        }  # fmt: skip
    debts = [{"monthly_payment": money(dice, 5000, 90000)} for _ in range(dice.randint(0, 3))]
    return {
        "application": {"value": {"amount_minor": money(dice, 500000, 9000000), "months": dice.choice([12, 24, 36, 60]),
                                  "applicants": applicants, "debts": debts}},
        "policy": {"value": {"base_rate": dice.choice([0.01, 0.0125, 0.0149]), "max_commitment": 0.35,
                             "spread_by_grade": {"A": 0.001, "B": 0.0035, "C": 0.007},
                             "blocked_documents": ["D007", "D013"],
                             "required_documents": {"employed": ["id", "payslip"], "self": ["id", "tax_return", "bank_statement"]}}},
    }  # fmt: skip


def fulfilment(dice: random.Random) -> dict:
    stock = {
        f"SKU-{n}": {"quantity": dice.randint(0, 30), "warehouse": dice.choice(["north", "south", "east"]),
                     "weight_g": dice.randint(50, 6000), "tags": dice.sample(["fragile", "cold", "bulky"], dice.randint(0, 2))}
        for n in range(12)
    }  # fmt: skip
    lines = [
        {"id": f"l{n}", "sku": f"SKU-{dice.randint(0, 13)}", "quantity": dice.randint(1, 8),
         "unit_price_minor": dice.randint(99, 8999), "description": dice.choice(["  Café mug ", "Lamp", "Cabo USB-C  "])}
        for n in range(dice.randint(1, dice.choice([4, 8, 25])))
    ]  # fmt: skip
    customer = {"name": dice.choice(NAMES), "city": dice.choice(CITIES), "tier": dice.choice(["gold", "silver", "none"])}
    facts = {"order": {"value": {"lines": lines, "customer": customer}}, "stock": {"value": stock}}
    if dice.random() < 0.5:
        facts["settings"] = {"value": {"discounts": {"gold": 12}, "free_shipping_minor": dice.choice([10000, 50000])}}
    return facts


def claims(dice: random.Random) -> dict:
    described = ["Notebook screen", "Water damage to floor", "Ring (jewellery)", "Televisão 55\"", "Bicycle", "Cash in drawer"]
    items = {
        f"i{n}": {"category": dice.choice(["electronics", "property", "jewellery", "sports", "other"]),
                  "description": dice.choice(described), "amount_minor": money(dice, 10000, 800000),
                  "invoice": dice.choice(["", "INV-1", "INV-2", f"INV-{dice.randint(3, 500)}"])}
        for n in range(dice.randint(1, 6))
    }  # fmt: skip
    history = [{"days_ago": dice.randint(1, 900)} for _ in range(dice.choice([0, 0, 1, 3, 5]))]
    return {
        "claim": {"value": {"id": f"{dice.randint(1000, 9999)}", "items": items, "history": history,
                            "days_since_start": dice.choice([5, 29, 30, 200, 900])}},
        "contract": {"value": {"holder": dice.choice(NAMES), "deductible_minor": dice.choice([0, 25000, 50000]),
                               "categories": ["electronics", "property", "jewellery", "sports"], "excluded_words": ["cash", "ring"],
                               "limits": {"electronics": 300000, "jewellery": 150000}, "default_limit_minor": 500000,
                               "auto_limit_minor": 400000}},
    }  # fmt: skip


def billing(dice: random.Random) -> dict:
    seats = [
        {"email": email(dice, dice.choice(NAMES)), "role": dice.choice(["admin", "user", "user"]), "active": dice.random() < 0.8}
        for _ in range(dice.randint(1, 20))
    ]
    invoices = {
        f"inv{n}": {"status": dice.choice(["open", "paid", "open"]), "amount_minor": money(dice, 1000, 400000),
                    "due": f"2026-{dice.randint(9, 12):02}-{dice.randint(1, 28):02}T12:00:00{dice.choice(['Z', '-03:00', '+01:00'])}"}
        for n in range(dice.randint(0, 5))
    }  # fmt: skip
    plan = dice.choice(["starter", "team", "enterprise"])
    usage = [{"units": dice.randint(0, {"starter": 900, "team": 9000, "enterprise": 90000}[plan])} for _ in range(dice.randint(1, 4))]
    return {
        "account": {"value": {"company": dice.choice(["Açaí Ltda", "Blue Ocean Inc", "Grün GmbH"]), "plan": plan,
                              "cycle": dice.choice(["monthly", "yearly"]), "vip": dice.random() < 0.2,
                              "tax_rate": dice.choice([0, 0.05, 0.0725, 0.19, 0.23]), "seats": seats, "usage": usage, "invoices": invoices}},
        "clock": {"value": {"now": f"2026-12-{dice.randint(1, 30):02}T09:30:00Z"}},
    }  # fmt: skip


RULE_SETS = {"lending": lending, "fulfilment": fulfilment, "claims": claims, "billing": billing}


def outputs(answer: dict) -> dict[str, list]:
    """The `emit` and `task` outputs of an answer by rule id; their order means nothing."""
    by_rule: dict[str, list] = {}
    for kind in ("emit", "task"):
        for output in answer["ok"].get(kind, []):
            by_rule.setdefault(output["rule"], []).append(output)
    return {rule: sorted(found, key=lambda o: json.dumps(o, sort_keys=True)) for rule, found in by_rule.items()}


def main(report: Path) -> None:
    engines = [name for name, package in ENGINES.items() if find_spec(package)]
    lines, fired, declared, rows = [], {}, {}, []
    for rule_set, facts_of in RULE_SETS.items():
        source = (Path(__file__).parent / "normal" / f"{rule_set}.rego").read_text()
        declared[rule_set] = set(source.split('"rule": "')[1:])
        declared[rule_set] = {part.split('"')[0] for part in declared[rule_set]}
        fired[rule_set] = set()
        tally = {engine: {"same": 0, "different": 0, "failed": 0, "rules": set(), "error": ""} for engine in engines}
        dice = random.Random(rule_set)
        for number in range(FACT_SETS):
            facts = {rule_set: {name: fact["value"] for name, fact in facts_of(dice).items()}}
            data = as_the_library_writes(json.dumps(facts))
            expected = run("opa", source, data)
            if "ok" not in expected:
                sys.exit(f"{rule_set} {number}: opa gave no answer, fix the rules or the facts: {expected}")
            right = outputs(expected)
            fired[rule_set] |= set(right)
            for engine in engines:
                got = run(engine, source, data)
                if "ok" not in got:
                    tally[engine]["failed"] += 1
                    tally[engine]["error"] = json.dumps(got, ensure_ascii=False)[:200]
                    lines.append({"rules": rule_set, "facts": number, "engine": engine, "got": got})
                    continue
                found = outputs(got)
                wrong = [r for r in sorted(set(right) | set(found)) if canon(right.get(r, [])) != canon(found.get(r, []))]
                tally[engine]["different" if wrong else "same"] += 1
                tally[engine]["rules"] |= set(wrong)
                lines += [{"rules": rule_set, "facts": number, "engine": engine, "rule": r,
                           "opa": right.get(r, []), "got": found.get(r, [])} for r in wrong]  # fmt: skip
        rows.append((rule_set, tally))
    report.parent.mkdir(parents=True, exist_ok=True)
    text = "".join(json.dumps(line, ensure_ascii=False, default=str) + "\n" for line in lines)
    report.write_text(text.encode("utf-8", "replace").decode())
    print(f"normal rules, {FACT_SETS} sets of facts each, compared with opa")
    for rule_set, tally in rows:
        silent = sorted(declared[rule_set] - fired[rule_set])
        print(f"  {rule_set}: {len(declared[rule_set])} rules" + (f", never fired: {silent}" if silent else ""))
        for engine, counts in tally.items():
            print(f"    {engine:8} same {counts['same']}, different {counts['different']}, failed {counts['failed']}"
                  + (f"; rules: {', '.join(sorted(counts['rules']))}" if counts["rules"] else "")
                  + (f"; {counts['error']}" if counts["error"] else ""))  # fmt: skip
    print(f"details: {report}")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
