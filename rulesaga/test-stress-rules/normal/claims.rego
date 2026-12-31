# Insurance claim: coverage of each claimed item, deductible, fraud signals and who has to look at it.
package rules.t.c

import rego.v1

claim := input.facts.input.claims.claim.value

contract := input.facts.input.claims.contract.value

covered[id] := item if {
	some id, item in claim.items
	item.category in contract.categories
	not excluded(item)
}

excluded(item) if {
	some word in contract.excluded_words
	contains(lower(item.description), word)
}

capped(item) := min([item.amount_minor, object.get(contract.limits, item.category, contract.default_limit_minor)])

claimed := sum([item.amount_minor | some item in claim.items])

eligible := sum([capped(item) | some item in covered])

payout := max([0, eligible - contract.deductible_minor])

signals contains "early_claim" if claim.days_since_start < 30

signals contains "repeated" if count([c | some c in claim.history; c.days_ago <= 365]) >= 3

signals contains "round_amounts" if {
	count(claim.items) >= 2
	count([1 | some item in claim.items; item.amount_minor % 10000 == 0]) == count(claim.items)
}

signals contains "duplicate_invoice" if {
	invoices := [item.invoice | some item in claim.items; item.invoice != ""]
	count(invoices) != count({i | some i in invoices})
}

weights := {"early_claim": 0.3, "repeated": 0.4, "round_amounts": 0.1, "duplicate_invoice": 0.7}

risk := sum([weights[s] | some s in signals])

default route := "automatic"

route := "investigation" if risk >= 0.7

route := "adjuster" if {
	risk < 0.7
	needs_adjuster
}

needs_adjuster if payout > contract.auto_limit_minor

needs_adjuster if risk > 0.3

emit contains {"name": "derived.claims.item", "item": id, "value": {"covered": true, "amount_minor": capped(item), "note": sprintf("%s: %d of %d", [item.category, capped(item), item.amount_minor])}, "rule": "claims.covered"} if {
	some id, item in covered
}

emit contains {"name": "derived.claims.refused", "item": id, "value": {"reason": sprintf("%q is not covered", [item.description])}, "rule": "claims.refused"} if {
	some id, item in claim.items
	not covered[id]
}

emit contains {"name": "derived.claims.summary", "value": {"claimed_minor": claimed, "eligible_minor": eligible, "payout_minor": payout, "ratio": payout / claimed}, "rule": "claims.summary"} if {
	claimed > 0
}

emit contains {"name": "derived.claims.risk", "value": {"score": risk, "signals": signals, "route": route}, "rule": "claims.risk"}

emit contains {"name": "goal.claims.settled", "value": {"payout_minor": payout}, "rule": "claims.settled"} if {
	route == "automatic"
	payout > 0
}

task contains {"name": "task.claims.investigate", "params": {"signals": sort([s | some s in signals])}, "rule": "claims.investigate"} if {
	route == "investigation"
}

task contains {"name": "task.claims.assess", "params": {"holder": contract.holder, "payout_minor": payout}, "rule": "claims.assess"} if {
	route == "adjuster"
}

task contains {"name": "task.claims.pay", "params": {"payout_minor": payout, "reference": sprintf("CLM-%s-%d", [claim.id, payout])}, "rule": "claims.pay"} if {
	route == "automatic"
	payout > 0
}

task contains {"name": "task.claims.ask_invoice", "item": id, "params": {}, "rule": "claims.ask_invoice"} if {
	some id, item in covered
	item.invoice == ""
}
