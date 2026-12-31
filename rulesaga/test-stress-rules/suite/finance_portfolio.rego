# Finance: investment portfolio - valuation, allocation limits, risk and rebalancing.
package rules.t.c

import rego.v1

positions := input.facts.input.d.records.value

params := input.facts.input.d.params.value

value(p) := round(p.quantity * p.price_minor)

cost(p) := round(p.quantity * p.cost_minor)

gain(p) := value(p) - cost(p)

nav := sum([value(p) | some p in positions])

classes := {p.asset_class | some p in positions}

class_value(c) := sum([value(p) | some p in positions; p.asset_class == c])

weight(c) := class_value(c) / nav if nav > 0

target(c) := object.get(params.targets, c, 0)

drift(c) := weight(c) - target(c)

breached contains c if {
	some c in classes
	abs(drift(c)) > params.tolerance
}

risk := sum([(value(p) * p.volatility) | some p in positions]) / nav if nav > 0

rating_rank := {"AAA": 1, "AA": 2, "A": 3, "BBB": 4, "BB": 5, "B": 6}

junk(p) if rating_rank[p.rating] > rating_rank[params.min_rating]

emit contains {"name": "derived.fund.value", "item": id, "value": value(p), "rule": "fund.value"} if {
	some id, p in positions
}

emit contains {"name": "derived.fund.gain", "item": id, "value": gain(p), "rule": "fund.gain"} if {
	some id, p in positions
}

emit contains {"name": "derived.fund.return", "item": id, "value": round((gain(p) / cost(p)) * 10000) / 10000, "rule": "fund.return"} if {
	some id, p in positions
	cost(p) > 0
}

emit contains {"name": "derived.fund.nav", "value": nav, "rule": "fund.nav"}

emit contains {"name": "derived.fund.class", "item": c, "value": class_value(c), "rule": "fund.class_value"} if {
	some c in classes
}

emit contains {"name": "derived.fund.weight", "item": c, "value": weight(c), "rule": "fund.weight"} if {
	some c in classes
}

emit contains {"name": "alarm.fund.drift", "item": c, "value": drift(c), "rule": "fund.drift"} if {
	some c in breached
}

emit contains {"name": "derived.fund.risk", "value": risk, "rule": "fund.risk"}

emit contains {"name": "alarm.fund.risk", "value": risk - params.max_risk, "rule": "fund.risk_limit"} if {
	risk > params.max_risk
}

emit contains {"name": "alarm.fund.rating", "item": id, "value": p.rating, "rule": "fund.rating_floor"} if {
	some id, p in positions
	junk(p)
}

emit contains {"name": "alarm.fund.single", "item": id, "value": value(p) / nav, "rule": "fund.single_name"} if {
	some id, p in positions
	value(p) > nav * params.max_single
}

emit contains {"name": "derived.fund.best", "value": max([gain(p) | some p in positions]), "rule": "fund.best"}

emit contains {"name": "derived.fund.worst", "value": min([gain(p) | some p in positions]), "rule": "fund.worst"}

emit contains {"name": "derived.fund.losers", "value": sort([p.ticker | some p in positions; gain(p) < 0]), "rule": "fund.losers"}

emit contains {"name": "derived.fund.dividends", "value": sum([(value(p) * p.dividend_yield) | some p in positions]), "rule": "fund.dividends"}

task contains {"name": "task.fund.sell", "item": c, "params": {"amount_minor": round(drift(c) * nav)}, "rule": "fund.sell"} if {
	some c in breached
	drift(c) > 0
}

task contains {"name": "task.fund.buy", "item": c, "params": {"amount_minor": round((0 - drift(c)) * nav)}, "rule": "fund.buy"} if {
	some c in breached
	drift(c) < 0
}

task contains {"name": "task.fund.stop_loss", "item": id, "params": {"ticker": p.ticker, "loss_minor": 0 - gain(p)}, "rule": "fund.stop_loss"} if {
	some id, p in positions
	cost(p) > 0
	gain(p) / cost(p) < -0.2
}

task contains {"name": "task.fund.harvest", "item": id, "params": {"ticker": p.ticker}, "rule": "fund.harvest"} if {
	some id, p in positions
	gain(p) < -100000
	p.asset_class != "cash"
}

task contains {"name": "task.fund.report", "params": {"summary": sprintf("nav %d in %d positions", [nav, count(positions)]), "breaches": sort([c | some c in breached])}, "rule": "fund.report"}
