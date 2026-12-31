"""Generates 30 synthetic applications in the layout the library requires.

usage: python generate.py <out folder> [name ...]

Every aggregate gets signal facts, screening rules (finding, escalation, exposure alarm), a review task,
and a published verdict that gates the aggregates downstream of it. The `case` aggregate ends the session.
"""

import json
import random
import sys
import textwrap
from pathlib import Path

# name, business, units per aggregate, items per signal, topology, style, aggregate names, aggregate count, topics
SYSTEMS = [
    # small
    ("cafe_loyalty", "coffee chain rewards", 1, 2, "chain", "review", "visit reward", 2, "stamp spend"),
    ("library_loan", "public library lending", 2, 2, "chain", "review", "member loan fine", 3, "overdue damage"),
    ("gym_membership", "fitness club contracts", 2, 2, "star", "review", "signup billing access", 3, "arrears health"),
    ("hotel_booking", "hotel reservations", 2, 3, "chain", "probe", "guest room deposit", 3, "stay rate"),
    ("pet_insurance", "small animal claims", 3, 2, "chain", "review", "policy claim payout", 3, "breed cost"),
    ("event_tickets", "concert ticket resale", 3, 2, "star", "probe", "buyer seat transfer", 3, "scalping price"),
    ("school_enrolment", "school admissions", 4, 2, "chain", "review", "pupil place fee", 3, "catchment sibling"),
    ("car_rental", "vehicle hire", 3, 3, "dag", "review", "driver vehicle deposit damage", 4, "age mileage"),
    # medium
    ("order_fulfilment", "online retail", 6, 4, "dag", "review", "order stock payment shipment returns", 5, "fraud basket"),
    ("consumer_loan", "retail lending", 8, 2, "chain", "review", "applicant income credit offer disbursal", 5, "debt salary"),
    ("travel_expense", "corporate expenses", 8, 6, "star", "review", "trip receipt policy tax payout", 5, "limit perdiem"),
    ("hr_onboarding", "employee onboarding", 6, 2, "dag", "probe", "candidate contract payroll access equipment training", 6, "visa background"),
    ("telecom_provision", "fibre provisioning", 6, 3, "chain", "probe", "address survey network install billing support", 6, "signal duct"),
    ("real_estate", "property closing", 12, 2, "dag", "review", "listing offer title mortgage survey escrow", 6, "lien zoning"),
    ("gov_permit", "building permits", 14, 2, "star", "review", "application planning fire environment heritage fee", 6, "height noise"),
    ("university", "university admissions", 10, 3, "chain", "review", "applicant exam scholarship housing visa enrolment", 6, "grade essay"),
    ("marketplace_dispute", "marketplace disputes", 10, 5, "dag", "review", "buyer seller parcel evidence refund appeal", 6, "delay counterfeit"),
    ("saas_billing", "subscription billing", 9, 8, "star", "probe", "account plan usage invoice dunning credit", 6, "overage churn"),
    # large
    ("auto_claims", "motor insurance claims", 20, 3, "dag", "review", "policy incident vehicle injury liability fraud reserve payout recovery litigation", 10, "severity photo"),
    ("kyc_aml", "bank onboarding and anti money laundering", 24, 2, "star", "review", "identity sanctions ownership source geography product behaviour case_file media risk", 10, "watchlist structuring"),
    ("prior_auth", "health prior authorisation", 16, 3, "chain", "probe", "member benefit provider diagnosis drug procedure necessity appeal", 8, "dosage history"),
    ("clinical_trial", "clinical trial enrolment", 22, 2, "dag", "review", "consent eligibility labs imaging genetics randomisation supply safety visits monitoring ethics closeout", 12, "vitals adverse"),
    ("customs", "customs clearance", 20, 4, "dag", "probe", "declaration tariff origin licence inspection duty carrier warehouse release audit", 10, "hazard valuation"),
    ("trade_finance", "letters of credit", 25, 2, "chain", "review", "applicant beneficiary instrument documents shipment compliance collateral pricing settlement amendment", 10, "discrepancy tenor"),
    ("pharma_release", "pharmaceutical batch release", 30, 2, "dag", "review", "materials mixing filling sterility stability packaging labelling deviation capa release serialisation distribution", 12, "assay particle"),
    ("airline_disruption", "airline disruption recovery", 28, 3, "star", "probe", "flight crew aircraft passenger rebooking hotel voucher baggage compensation regulator", 10, "curfew connection"),
    # very large: about 5000 rules and thousands of facts
    ("core_banking", "universal bank case handling", 31, 2, "dag", "review", "party account deposit lending cards payments treasury markets custody trade tax ledger limit fraud aml reporting", 40, "exposure velocity"),
    ("hospital_network", "hospital network care pathway", 50, 2, "chain", "review", "admission triage pharmacy surgery ward imaging pathology discharge billing insurer", 25, "allergy acuity"),
    ("national_tax", "national tax assessment", 122, 2, "star", "review", "income property vat payroll customs excise capital estate credits audit", 10, "residency offset"),
    ("megacorp_erp", "conglomerate resource planning", 31, 2, "dag", "probe", "sales purchasing inventory production quality logistics finance assets projects service", 40, "variance leadtime"),
]

def camel(*parts: str) -> str:
    return "".join(w.capitalize() for p in parts for w in p.split("_"))


def meta(rule: str, description: str, task: bool = False) -> str:
    body = textwrap.fill(description, 90, initial_indent="#   ", subsequent_indent="#   ")
    return (
        f"# METADATA\n# title: {rule}\n# description: >-\n{body}\n# custom:\n#   relevance: >-\n"
        "#     The business must act on this signal before the customer is affected.\n"
        "#   risk: >-\n#     A wrong threshold delays the customer or lets a bad case pass.\n"
        "#   policies: >-\n#     none\n"
    )


def aggregates_of(names: str, count: int) -> list[str]:
    base = names.split()
    suffixes = ["", "_retail", "_corporate", "_international", "_legacy"]
    found = [f"{n}{s}" for s in suffixes for n in base]
    return found[:count]


def upstream_of(topology: str, aggregates: list[str], n: int, rng: random.Random) -> list[str]:
    """Aggregates whose verdict gates the review of aggregate n. Chains are cut in lanes of 5."""
    if n == 0:
        return []
    if topology == "chain":
        return [] if n % 5 == 0 else [aggregates[n - 1]]
    if topology == "star":
        return [aggregates[0]]
    return rng.sample(aggregates[max(0, n - 4) : n], k=min(n, rng.choice((1, 1, 2))))


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


class App:
    def __init__(self, out: Path, index: int, spec: tuple) -> None:
        name, business, units, items, topology, style, names, count, topics = spec
        self.name, self.business, self.units, self.items = name, business, units, items
        self.style, self.topics = style, topics.split()
        self.package = f"app{index:02d}_{name}"
        self.root = out / self.package / self.package
        self.tests = out / self.package / "tests" / self.package
        rng = random.Random(index)
        self.aggregates = aggregates_of(names, count)
        self.upstream = {a: upstream_of(topology, self.aggregates, n, rng) for n, a in enumerate(self.aggregates)}
        read = {u for found in self.upstream.values() for u in found}
        self.sinks = [a for a in self.aggregates if a not in read]

    def topic(self, k: int) -> str:
        return f"{self.topics[k % len(self.topics)]}_{k:03d}"

    def tasks_of(self, a: str) -> list[str]:
        probes = [f"probe_{self.topic(k)}" for k in range(self.units)] if self.style == "probe" else []
        return [*probes, "review"]

    # python files

    def facts_py(self, a: str) -> str:
        A = camel(a)
        models, facts = [], []
        for k in range(self.units):
            t = self.topic(k)
            for kind, short, attrs in (
                ("input", f"{t}_signal", [("score", "int"), ("amount_minor", "int")]),
                ("derived", f"{t}_finding", [("level", 'Literal["flagged", "clear"]')]),
                ("alarm", f"{t}_exposure", [("high", "bool")]),
            ):
                model = f"{A}{camel(short)}"
                rows = "\n".join(
                    f'    {n}: {tp} = attribute("The {n.replace("_", " ")} of this {a} {t} record, '
                    f'which decides how the customer is treated.")'
                    for n, tp in attrs
                )
                if kind == "input":
                    models.append(
                        f"class {model}Row(BaseModel):\n{rows}\n\n\nclass {model}(BaseModel):\n"
                        f"    items: dict[str, {model}Row] = attribute(\"Every {t} record of the {a}, "
                        'keyed by the subject it is about.")\n'
                    )
                else:
                    models.append(f"class {model}(BaseModel):\n{rows}\n")
                keyed = "" if kind == "input" else " keyed=True,"
                facts.append(
                    f'        FactType("{kind}.{a}.{short}", {model},{keyed} '
                    f'description="The {short.replace("_", " ")} of the {a} for each subject under study."),'
                )
        for short, attr, tp, published in (
            ("escalation", "needed", "bool", False),
            ("verdict", "decision", 'Literal["approved", "rejected"]', True),
        ):
            model = f"{A}{camel(short)}"
            models.append(
                f"class {model}(BaseModel):\n    {attr}: {tp} = attribute("
                f'"The {attr} of the {a} {short}, which decides what happens to the customer.")\n'
            )
            pub = " published=True," if published and self.is_read(a) else ""
            facts.append(
                f'        FactType("derived.{a}.{short}", {model}, keyed=True,{pub} '
                f'description="The {short} of the {a} for each subject under study."),'
            )
        return (
            f'"""The {a} aggregate of {self.business}."""\n\nfrom typing import Literal\n\n'
            "from pydantic import BaseModel\n\n"
            "from stateful_rules.app.facts.catalog import Aggregate, FactType, attribute\n\n\n"
            + "\n\n".join(models)
            + f'\n\nAGGREGATE = Aggregate(\n    "{a}",\n    facts=(\n'
            + "\n".join(facts)
            + "\n    ),\n)\n"
        )

    def is_read(self, a: str) -> bool:
        return True  # every verdict is read by a downstream review or by the case goals

    def tasks_py(self, a: str) -> str:
        A = camel(a)
        parts = [
            f"class {A}Params(BaseModel):\n    subject: str = attribute("
            f'"Which subject the {a} work is about, so that the answer reaches it.")\n',
            f'class {A}Answer(BaseModel):\n    decision: Literal["approved", "rejected"] = attribute('
            f'"What the {a} desk decided about the subject under study.")\n',
        ]
        tasks = "\n".join(
            f'    TaskType("task.{a}.{t}", mode="async", late_window=0, params_model={A}Params, reply_model={A}Answer, '
            f'description="Asks the {a} desk to look at one subject."),'
            for t in self.tasks_of(a)
        )
        return (
            f'"""Tasks of the {a} aggregate."""\n\nfrom typing import Literal\n\n'
            "from pydantic import BaseModel\n\n"
            "from stateful_rules.app.facts.catalog import TaskType, attribute\n\n\n"
            + "\n\n".join(parts)
            + f"\n\nTASKS = (\n{tasks}\n)\n"
        )

    # rules

    def unit_rules(self, a: str, k: int) -> list[str]:
        t = self.topic(k)
        rid = f"{a}.%s_{t}"
        signal = f"input.facts.input.{a}.{t}_signal.value.items[id]"
        out = []
        if self.style == "probe":
            out.append(
                meta(rid % "probe", f"Asks the desk to verify every {t} signal of the {a} before judging it.")
                + f'task contains {{"name": "task.{a}.probe_{t}", "item": id, "params": {{"subject": id}}, '
                f'"rule": "{rid % "probe"}"}} if {{\n\t{signal}.score >= 0\n}}\n'
            )
            extra = f'\tinput.facts.reply.{a}.probe_{t}.value.items[id].decision == "approved"\n'
        else:
            extra = ""
        for verb, level, op in (("flag", "flagged", ">="), ("clear", "clear", "<")):
            out.append(
                meta(rid % verb, f"Marks a {t} record of the {a} as {level} when its score is on that side of 50.")
                + f'emit contains {{"name": "derived.{a}.{t}_finding", "item": id, "value": {{"level": "{level}"}}, '
                f'"rule": "{rid % verb}"}} if {{\n\t{signal}.score {op} 50\n{extra}}}\n'
            )
        out.append(
            meta(rid % "escalate", f"A flagged {t} finding of the {a} needs a person to look at the subject.")
            + f'emit contains {{"name": "derived.{a}.escalation", "item": id, "value": {{"needed": true}}, '
            f'"rule": "{rid % "escalate"}"}} if {{\n'
            f'\tinput.facts.derived.{a}.{t}_finding.value.items[id].level == "flagged"\n}}\n'
        )
        out.append(
            meta(rid % "warn", f"Warns people when the money at stake on a {t} record of the {a} is large.")
            + f'emit contains {{"name": "alarm.{a}.{t}_exposure", "item": id, "value": {{"high": true}}, '
            f'"rule": "{rid % "warn"}"}} if {{\n\t{signal}.amount_minor > 100000\n}}\n'
        )
        return out

    def decision_rules(self, a: str) -> list[str]:
        gates = "".join(
            f'\tinput.facts.derived.{u}.verdict.value.items[id].decision == "approved"\n' for u in self.upstream[a]
        )
        out = [
            meta(f"{a}.request_review", f"Asks the {a} desk to review an escalated subject cleared upstream.")
            + f'task contains {{"name": "task.{a}.review", "item": id, "params": {{"subject": id}}, '
            f'"rule": "{a}.request_review"}} if {{\n'
            f"\tinput.facts.derived.{a}.escalation.value.items[id].needed == true\n{gates}}}\n"
        ]
        for decision in ("approved", "rejected"):
            rid = f"{a}.publish_{decision}_verdict"
            out.append(
                meta(rid, f"Publishes that the {a} desk {decision} the subject, for other areas to use.")
                + f'emit contains {{"name": "derived.{a}.verdict", "item": id, "value": {{"decision": "{decision}"}}, '
                f'"rule": "{rid}"}} if {{\n\tinput.facts.reply.{a}.review.value.items[id].decision == "{decision}"\n}}\n'
            )
        return out

    def rego(self, a: str, topic: str, rules: list[str]) -> str:
        head = (
            f"# METADATA\n# description: >-\n#   Rules of the {a} about {topic.replace('_', ' ')}. They turn signals "
            "into findings and published\n#   verdicts that other areas may rely on.\n"
            f"package rules.{a}.{topic}\n\nimport rego.v1\n\n"
        )
        return head + "\n".join(rules)

    def split(self, folder: str, a: str, topic: str, rules: list[str]) -> None:
        """Keep each file under the 25 rule and 2000 word limits."""
        chunk, size, number = [], 0, 0
        for rule in [*rules, None]:
            count = len(rule.split()) if rule else 0
            if chunk and (rule is None or len(chunk) >= 25 or size + count > 1900):
                number += 1
                name = f"{topic}_{number:02d}"
                write(self.root / folder / "rules" / f"{name}.rego", self.rego(a, name, chunk))
                chunk, size = [], 0
            if rule:
                chunk.append(rule)
                size += count

    def case(self) -> None:
        facts = (
            '"""The case: when it opens, closes and how it ends."""\n\n'
            "from pydantic import BaseModel\n\n"
            "from stateful_rules.app.facts.catalog import Aggregate, FactType, Goal, attribute\n\n\n"
            "class CaseOpening(BaseModel):\n    id: str = attribute(\"The reference the customer quotes about this case.\")\n\n\n"
            "class CaseClosure(BaseModel):\n    reason: str = attribute(\"Why the business considers the case ready to close.\")\n\n\n"
        )
        keeps = ", ".join(f'"task.{a}.{t}"' for a in self.aggregates for t in self.tasks_of(a))
        facts += (
            'AGGREGATE = Aggregate(\n    "case",\n    facts=(\n'
            '        FactType("input.case.opening", CaseOpening, description="The case was opened by a customer or system."),\n'
            '        FactType("input.case.closure", CaseClosure, description="The business asks for the case to be closed."),\n'
            '        FactType("timer.case.deadline", description="Time the whole case has before it expires."),\n'
            "    ),\n    goals=(\n"
            f'        Goal("goal.case.completed", keeps=({keeps},), priority=20, description="Every area approved and the case closed."),\n'
            '        Goal("goal.case.rejected", priority=10, description="One area rejected the subject of the case."),\n'
            '        Goal("goal.case.expired", priority=30, description="The case was not finished in time."),\n'
            "    ),\n)\n"
        )
        write(self.root / "case" / "facts.py", facts)
        rules = [
            meta("case.start_deadline", "Starts the clock of the case when it opens, so it cannot stay open forever.")
            + 'emit contains {"name": "timer.case.deadline", "value": {"seconds": 2592000, "start_key": o.id}, '
            '"rule": "case.start_deadline"} if {\n\to := input.facts.input.case.opening.value\n}\n',
            meta("case.expire_late_case", "Expires a case whose deadline fired before it was finished.")
            + 'emit contains {"name": "goal.case.expired", "rule": "case.expire_late_case"} if {\n'
            "\tinput.facts.timer.case.deadline.value.items[id].fired_at\n}\n",
        ]
        sinks = "".join(
            f'\tinput.facts.derived.{a}.verdict.value.items[_].decision == "approved"\n' for a in self.sinks
        )
        rules.append(
            meta("case.complete_approved_case", "Completes the case once every final area approved and closure was asked.")
            + 'emit contains {"name": "goal.case.completed", "rule": "case.complete_approved_case"} if {\n'
            f"\tinput.facts.input.case.closure.value.reason\n{sinks}}}\n"
        )
        rules += [
            meta(f"case.reject_{a}_refusal", f"Rejects the whole case when the {a} rejects a subject.")
            + f'emit contains {{"name": "goal.case.rejected", "rule": "case.reject_{a}_refusal"}} if {{\n'
            f'\tinput.facts.derived.{a}.verdict.value.items[_].decision == "rejected"\n}}\n'
            for a in self.aggregates
        ]
        self.split("case", "case", "outcomes", rules)

    def inputs(self) -> list[dict]:
        events = [{"kind": "input", "name": "input.case.opening", "value": {"id": "c1"}}]
        for a in self.aggregates:
            for k in range(self.units):
                rows = {
                    f"i{n}": {"score": 80 if n % 2 == 0 else 20, "amount_minor": 500_000 if n == 0 else 10}
                    for n in range(self.items)
                }
                events.append({"kind": "input", "name": f"input.{a}.{self.topic(k)}_signal", "value": {"items": rows}})
        return events

    def ancestors(self, a: str) -> list[str]:
        found: list[str] = []
        for u in self.upstream[a]:
            found += [x for x in [*self.ancestors(u), u] if x not in found]
        return found

    def scenario(self, a: str) -> dict:
        """Own inputs and those upstream, approvals upstream, then a refusal by this aggregate."""
        chain = [*self.ancestors(a), a]
        names = {f"input.{x}." for x in chain}
        events = [e for e in self.inputs() if e["name"].startswith(("input.case", *names))]
        for x in chain:
            for t in self.tasks_of(x):
                subjects = [f"i{n}" for n in range(self.items)] if t != "review" else ["i0"]
                for s in subjects:
                    decision = "rejected" if (x == a and t == "review") else "approved"
                    events.append(
                        {"kind": "outcome", "task": f"task.{x}.{t}", "item": s, "op": "reply", "outcome": "applied",
                         "data": {"decision": decision}}
                    )  # fmt: skip
        return {"description": f"The {a} refuses a subject.", "events": events, "expect": {}}

    def approvals(self) -> list[dict]:
        """Every desk approves the first subject, upstream areas first; then closure is asked."""
        events = [
            {"kind": "outcome", "task": f"task.{a}.{t}", "item": s, "op": "reply", "outcome": "applied",
             "data": {"decision": "approved"}}
            for a in self.aggregates
            for t in self.tasks_of(a)
            for s in ([f"i{n}" for n in range(self.items)] if t != "review" else ["i0"])
        ]  # fmt: skip
        return [*events, {"kind": "input", "name": "input.case.closure", "value": {"reason": "done"}}]

    def build(self) -> dict:
        root = self.root
        write(root / "__init__.py", "")
        imports, entries, connectors = [], [], []
        for a in self.aggregates:
            write(root / a / "__init__.py", "")
            write(root / a / "facts.py", self.facts_py(a))
            write(root / a / "tasks.py", self.tasks_py(a))
            write(root / a / "adapters" / "__init__.py", "")
            write(root / a / "adapters" / "connectors" / "__init__.py", "")
            write(
                root / a / "adapters" / "connectors" / "desk.py",
                f'"""The {a} desk."""\n\nfrom stateful_rules.app.saga.contract import Outcome, Result\n\n\n'
                "class Desk:\n"
                + "".join(
                    f"    async def {op}(self, ctx):\n        return Outcome(Result.ACCEPTED, ref=ctx.key)\n\n"
                    for op in ("invoke", "status", "cancel", "compensate")
                ),
            )
            units = [rule for k in range(self.units) for rule in self.unit_rules(a, k)]
            self.split(a, a, "screening", units)
            self.split(a, a, "decisions", self.decision_rules(a))
            imports.append(f"from {self.package}.{a} import facts as {a}\nfrom {self.package}.{a} import tasks as {a}_tasks")
            imports.append(f"from {self.package}.{a}.adapters.connectors.desk import Desk as {camel(a)}Desk")
            entries.append(f"    replace({a}.AGGREGATE, tasks={a}_tasks.TASKS),")
            connectors += [f'    "task.{a}.{t}": {camel(a)}Desk(),' for t in self.tasks_of(a)]
            write(self.tests / a / "refused.json", json.dumps(self.scenario(a)))
        self.case()
        approved = {"description": "All approve.", "events": [*self.inputs(), *self.approvals()], "expect": {}}
        write(self.tests / "case" / "approved.json", json.dumps(approved))
        late = [*self.inputs()[:1], {"at": 3_000_000}]
        write(self.tests / "case" / "expired.json", json.dumps({"description": "Late.", "events": late, "expect": {}}))
        write(self.tests / "case" / "opened.json", json.dumps({"description": "Opening.", "events": self.inputs()[:1], "expect": {}}))
        write(root / "case" / "__init__.py", "")
        facts_imports = [x for x in imports if "desk" not in x]
        write(
            root / "models.py",
            '"""The catalog."""\n\nfrom dataclasses import replace\n\n'
            + "\n".join(facts_imports)
            + f"\nfrom {self.package}.case import facts as case\n"
            + "from stateful_rules.app.facts.catalog import Catalog\n\nMODELS = Catalog.from_aggregates(\n"
            + "\n".join(entries)
            + "\n    case.AGGREGATE,\n)\n",
        )
        write(
            root / "connectors.py",
            "\n".join(x for x in imports if "desk" in x) + "\n\nCONNECTORS = {\n" + "\n".join(connectors) + "\n}\n",
        )
        info = {
            "name": self.name, "package": self.package, "business": self.business, "aggregates": len(self.aggregates),
            "units": self.units, "items": self.items, "style": self.style,
        }  # fmt: skip
        write(root.parent / "events.json", json.dumps(self.inputs()))
        write(root.parent / "approvals.json", json.dumps(self.approvals()))
        write(root.parent / "info.json", json.dumps(info))
        return info


def main() -> None:
    out = Path(sys.argv[1])
    wanted = set(sys.argv[2:])
    for index, spec in enumerate(SYSTEMS, 1):
        if not wanted or spec[0] in wanted:
            print(App(out, index, spec).build()["package"])


if __name__ == "__main__":
    main()
