# Finance: treasury and payments - FX conversion, limits, screening and settlement.
package rules.t.c

import rego.v1

payments := input.facts.input.d.records.value

params := input.facts.input.d.params.value

base(p) := round(p.amount_minor * params.fx[p.currency])

total := sum([base(p) | some p in payments])

by_currency(c) := sum([p.amount_minor | some p in payments; p.currency == c])

currencies := {p.currency | some p in payments}

by_party(n) := sum([base(p) | some p in payments; p.party == n])

parties := {p.party | some p in payments}

sanctioned(p) if {
	some name in params.sanctioned
	contains(lower(p.party), lower(name))
}

valid_iban(p) if regex.match(`^[A-Z]{2}\d{2}[A-Z0-9]{8,30}$`, p.iban)

fee(p) := max([params.min_fee, round(base(p) * params.fee_rate)])

value_date(p) := time.parse_rfc3339_ns(p.value_date)

weekend(p) if time.weekday(value_date(p)) in {"Saturday", "Sunday"}

urgent(p) if p.priority == "urgent"

releasable contains id if {
	some id, p in payments
	valid_iban(p)
	not sanctioned(p)
	base(p) <= params.single_limit
}

emit contains {"name": "derived.pay.base", "item": id, "value": base(p), "rule": "pay.converted"} if {
	some id, p in payments
}

emit contains {"name": "derived.pay.fee", "item": id, "value": fee(p), "rule": "pay.fee"} if {
	some id, p in payments
}

emit contains {"name": "derived.pay.net", "item": id, "value": base(p) - fee(p), "rule": "pay.net"} if {
	some id, p in payments
}

emit contains {"name": "derived.pay.total", "value": total, "rule": "pay.total"}

emit contains {"name": "derived.pay.currency", "item": c, "value": by_currency(c), "rule": "pay.currency_total"} if {
	some c in currencies
}

emit contains {"name": "derived.pay.party", "item": n, "value": by_party(n), "rule": "pay.party_total"} if {
	some n in parties
}

emit contains {"name": "alarm.pay.party_limit", "item": n, "value": by_party(n) - params.party_limit, "rule": "pay.party_limit"} if {
	some n in parties
	by_party(n) > params.party_limit
}

emit contains {"name": "alarm.pay.sanction", "item": id, "value": p.party, "rule": "pay.sanction_hit"} if {
	some id, p in payments
	sanctioned(p)
}

emit contains {"name": "alarm.pay.iban", "item": id, "value": p.iban, "rule": "pay.bad_iban"} if {
	some id, p in payments
	not valid_iban(p)
}

emit contains {"name": "derived.pay.country", "item": id, "value": substring(p.iban, 0, 2), "rule": "pay.country"} if {
	some id, p in payments
	valid_iban(p)
}

emit contains {"name": "derived.pay.weekend", "item": id, "value": time.weekday(value_date(p)), "rule": "pay.weekend_value"} if {
	some id, p in payments
	weekend(p)
}

emit contains {"name": "derived.pay.settlement", "item": id, "value": time.date(time.add_date(value_date(p), 0, 0, 2)), "rule": "pay.settlement_date"} if {
	some id, p in payments
}

emit contains {"name": "derived.pay.cash", "value": params.cash_minor - total, "rule": "pay.cash_after"}

emit contains {"name": "alarm.pay.liquidity", "value": total - params.cash_minor, "rule": "pay.liquidity"} if {
	total > params.cash_minor
}

emit contains {"name": "derived.pay.fees", "value": sum([fee(p) | some p in payments]), "rule": "pay.fee_total"}

task contains {"name": "task.pay.release", "item": id, "params": {"amount_minor": payments[id].amount_minor, "currency": payments[id].currency}, "rule": "pay.release"} if {
	some id in releasable
}

task contains {"name": "task.pay.second_signature", "item": id, "params": {"amount_minor": base(p)}, "rule": "pay.second_signature"} if {
	some id, p in payments
	base(p) > params.single_limit
}

task contains {"name": "task.pay.screen", "item": id, "params": {"party": p.party}, "rule": "pay.screen"} if {
	some id, p in payments
	sanctioned(p)
}

task contains {"name": "task.pay.expedite", "item": id, "params": {"reference": sprintf("URG-%s-%d", [p.currency, base(p)])}, "rule": "pay.expedite"} if {
	some id, p in payments
	urgent(p)
	id in releasable
}

task contains {"name": "task.pay.hedge", "item": c, "params": {"currency": c, "amount_minor": by_currency(c)}, "rule": "pay.hedge"} if {
	some c in currencies
	c != "EUR"
	by_currency(c) > params.single_limit
}
