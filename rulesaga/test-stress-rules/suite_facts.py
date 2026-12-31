"""Facts for the rules in suite/: each function makes one set, {"records": {id: record}, "params": {...}}."""

import random

NAMES = ["Ana Souza", "João Conceição", "Zoë Müller", "Liam O'Brien", "Mia Chen", "Íris Gonçalves", "Noah Smith"]
NOW = "2026-12-15T12:00:00Z"


def day(dice: random.Random, year: int, first_month: int, last_month: int) -> str:
    return f"{year}-{dice.randint(first_month, last_month):02}-{dice.randint(1, 28):02}"


def stamp(dice: random.Random, year: int, first_month: int, last_month: int) -> str:
    return f"{day(dice, year, first_month, last_month)}T{dice.randint(0, 23):02}:00:00Z"


def records(dice: random.Random, prefix: str, make, low: int = 4, high: int = 25) -> dict:
    return {f"{prefix}{n}": make(n) for n in range(dice.randint(low, high))}


def loans(dice):
    def loan(_):
        return {"borrower": dice.choice(NAMES), "principal_minor": dice.randint(100000, 90000000),
                "rate": dice.choice([0.049, 0.0725, 0.11, 0.189]), "months": dice.choice([12, 36, 60, 240]),
                "due": stamp(dice, 2026, 7, 12), "sector": dice.choice(["retail", "property", "farming", "tech"]),
                "collateral_minor": dice.choice([0, dice.randint(100000, 90000000)])}  # fmt: skip

    return {"records": records(dice, "ln", loan),
            "params": {"asof": NOW, "max_ltv": 0.8, "max_share": 0.4,
                       "provision": {"1-30": 0.01, "31-90": 0.1, "90+": 0.45}}}  # fmt: skip


def ledger(dice):
    entries = {}
    for n in range(dice.randint(4, 14)):
        amount = dice.choice([dice.randint(100, 900000), 10000 * dice.randint(1, 90)])
        pair = dice.sample(["1000", "1200", "2000", "2100", "4000", "6000", "6100"], 2)
        booked, reference = day(dice, 2026, 11, 12), dice.choice([f"INV-{dice.randint(1000, 9999)}", "misc"])
        for side, account in zip(["debit", "credit"], pair, strict=True):
            entries[f"e{n}{side[0]}"] = {"journal": f"J{n}", "account": account, "side": side, "booked": booked,
                                         "amount_minor": amount, "reference": reference,
                                         "document": dice.choice(["scan.pdf", "scan.pdf", ""])}  # fmt: skip
    if dice.random() < 0.5:
        dice.choice(list(entries.values()))["amount_minor"] += dice.randint(1, 500)
    if dice.random() < 0.4:
        entries["dup"] = dict(dice.choice(list(entries.values())))
    return {"records": entries, "params": {"close_date": "2026-11-30", "approval_limit": 500000}}


def treasury(dice):
    def payment(_):
        currency = dice.choice(["EUR", "USD", "GBP", "BRL"])
        return {"party": dice.choice(["Acme Ltd", "Açaí Ltda", "Globex", "Nord Trading", "Initech"]), "currency": currency,
                "amount_minor": dice.randint(500, 4000000), "value_date": stamp(dice, 2026, 11, 12),
                "iban": dice.choice(["DE89370400440532013000", "GB82WEST12345698765432", "BR1800360305000010009795493C1", "XX-12"]),
                "priority": dice.choice(["normal", "normal", "urgent"])}  # fmt: skip

    return {"records": records(dice, "p", payment),
            "params": {"fx": {"EUR": 1, "USD": 0.92, "GBP": 1.17, "BRL": 0.165}, "sanctioned": ["globex"],
                       "single_limit": 2000000, "party_limit": 6000000, "cash_minor": dice.randint(1000000, 40000000),
                       "fee_rate": 0.0015, "min_fee": 250}}  # fmt: skip


def payroll(dice):
    def person(n):
        return {"name": dice.choice(NAMES), "salary_minor": dice.randint(150000, 1800000),
                "overtime_hours": dice.choice([0, 0, 4, 12, 30]), "dependents": dice.randint(0, 3),
                "hired": day(dice, dice.randint(2005, 2026), 1, 12), "rating": dice.choice(["low", "good", "great"]),
                "department": dice.choice(["Sales", "Ops", "Engineering"])}  # fmt: skip

    return {"records": records(dice, "s", person),
            "params": {"pension_cap": 90000, "dependent_allowance": 18959, "year": 2026, "max_overtime": 20,
                       "department_budget": 6000000, "bonus": {"good": 0.05, "great": 0.125},
                       "brackets": [{"from": 0, "to": 225920, "rate": 0}, {"from": 225920, "to": 282665, "rate": 0.075},
                                    {"from": 282665, "to": 466468, "rate": 0.15}, {"from": 466468, "to": 100000000, "rate": 0.275}]}}  # fmt: skip


def portfolio(dice):
    def position(n):
        cost = dice.randint(500, 90000)
        return {"ticker": f"TK{n:02}", "quantity": dice.choice([10, 100, 250, 12.5]), "cost_minor": cost,
                "price_minor": round(cost * dice.uniform(0.5, 1.6)), "asset_class": dice.choice(["equity", "bond", "cash"]),
                "volatility": dice.choice([0.02, 0.08, 0.18, 0.35]), "rating": dice.choice(["AAA", "AA", "A", "BBB", "BB", "B"]),
                "dividend_yield": dice.choice([0, 0.012, 0.031])}  # fmt: skip

    return {"records": records(dice, "x", position),
            "params": {"targets": {"equity": 0.6, "bond": 0.3, "cash": 0.1}, "tolerance": 0.05, "max_risk": 0.15,
                       "max_single": 0.2, "min_rating": "BBB"}}  # fmt: skip


def maintenance(dice):
    def asset(n):
        hours = dice.randint(500, 20000)
        return {"tag": dice.choice([f"P-{100 + n}", f"CMP-{200 + n}A", "pump 3"]), "hours": hours,
                "hours_at_service": hours - dice.randint(0, 2500), "service_interval_h": dice.choice([500, 1000, 2000]),
                "last_service": stamp(dice, 2026, 1, 12), "vibration_mm_s": [round(dice.uniform(0.5, 11), 1) for _ in range(dice.randint(3, 6))],
                "temperature_c": dice.randint(35, 100), "max_temperature_c": dice.choice([70, 85]),
                "criticality": dice.choice("ABC"), "status": dice.choice(["running", "running", "stopped"]),
                "parts": dice.sample(["bearing", "seal", "belt", "filter"], dice.randint(1, 3))}  # fmt: skip

    return {"records": records(dice, "a", asset), "params": {"asof": NOW, "max_days": 180}}


def quality(dice):
    def part(n):
        return {"serial": dice.choice([f"SN{dice.randint(100000, 999999)}"] * 9 + ["SN12"]), "lot": dice.choice(["L1", "L2", "L3"]),
                "nominal_mm": 25.0, "tolerance_mm": 0.05, "measured_mm": round(25 + dice.gauss(0.01, 0.04), 3),
                "operator": dice.choice(NAMES[:3]), "defects": dice.choice([[], [], [], ["burr"], ["scratch", "burr"], ["crack"]])}  # fmt: skip

    return {"records": records(dice, "q", part, 8, 40),
            "params": {"nominal_mm": 25.0, "max_sigma": 0.035, "min_yield": 0.8, "max_offset": 0.01}}  # fmt: skip


def structural(dice):
    light = dice.random() < 0.3  # a design with every member well within its limits

    def member(n):
        kind = dice.choice(["beam", "beam", "column"])
        return {"mark": f"{kind[0].upper()}{n + 1}", "kind": kind, "grade": dice.choice(["S235", "S275", "S355"]),
                "dead_kn": dice.randint(1, 4) if light else dice.randint(5, 120),
                "live_kn": dice.randint(1, 3) if light else dice.randint(5, 150),
                "span_m": 2.5 if light else dice.choice([2.5, 4, 6, 9]),
                "area_mm2": dice.choice([2850, 5380, 8450, 11600]), "modulus_mm3": dice.choice([194000, 557000, 1160000, 1930000]),
                "stiffness": 48000 if light else dice.choice([5, 4000, 17000, 48000]), "radius_mm": dice.choice([20, 34, 50, 80])}  # fmt: skip

    return {"records": records(dice, "m", member, 2, 15),
            "params": {"gamma": 1.1, "deflection_ratio": 360, "max_slenderness": 180, "review_kn": 250}}  # fmt: skip


def electrical(dice):
    small = dice.random() < 0.3  # a lightly loaded installation, with nothing overloaded

    def circuit(n):
        three = dice.random() < 0.3
        return {"label": dice.choice(["Kitchen sockets", "Lighting hall", "Socket lab", "Bomba d'água", "Iluminação"]),
                "panel": dice.choice(["DB1", "DB2"]), "phase": dice.choice(["L1", "L2", "L3"]), "phase_count": 3 if three else 1,
                "voltage_v": 400 if three else 230, "power_factor": dice.choice([0.8, 0.92, 1]),
                "power_w": dice.randint(100, 900) if small else dice.randint(200, 18000), "length_m": dice.randint(5, 120),
                "section_mm2": dice.choice([1.5, 2.5, 4, 6, 10]), "breaker_a": dice.choice([10, 16, 20, 32, 63]),
                "rcd": dice.random() < 0.5}  # fmt: skip

    return {"records": records(dice, "c", circuit, 3, 18),
            "params": {"demand_factor": 0.7, "max_drop_pct": 3, "max_imbalance": 0.2, "transformer_w": 45000}}  # fmt: skip


def sre(dice):
    def service(n):
        requests = dice.randint(10000, 5000000)
        return {"name": dice.choice([f"svc-{n}", f"payments-api-{n}", "Legacy_App"]), "team": dice.choice(["Core", "Growth"]),
                "requests": requests, "errors": int(requests * dice.choice([0, 0.0002, 0.002, 0.03])),
                "slo": dice.choice([0.999, 0.995, 0.99]), "latency_ms": [dice.randint(5, 900) for _ in range(20)],
                "latency_slo_ms": dice.choice([250, 600]), "peak_rps": dice.randint(10, 4000), "replicas": dice.randint(1, 12),
                "rps_per_replica": dice.choice([100, 250, 500]), "tier": dice.randint(1, 3),
                "last_deploy": stamp(dice, 2026, 8, 12), "version": dice.choice(["1.9.0", "2.0.0-rc.1", "2.4.1", "10.0.0"])}  # fmt: skip

    return {"records": records(dice, "v", service),
            "params": {"asof": NOW, "burn_factor": 2, "min_version": "2.0.0", "target_load": 0.65, "min_replicas": 2,
                       "max_age_h": 2160}}  # fmt: skip


FACTS = {
    "finance_loans": loans, "finance_ledger": ledger, "finance_treasury": treasury, "finance_payroll": payroll,
    "finance_portfolio": portfolio, "engineering_maintenance": maintenance, "engineering_quality": quality,
    "engineering_structural": structural, "engineering_electrical": electrical, "engineering_sre": sre,
}  # fmt: skip
