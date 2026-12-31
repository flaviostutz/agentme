# Finance: consumer and business loans - arrears, exposure, provisioning and collection.
package rules.t.c

import rego.v1

loans := input.facts.input.d.records.value

params := input.facts.input.d.params.value

asof := time.parse_rfc3339_ns(params.asof)

days_past(loan) := floor((asof - time.parse_rfc3339_ns(loan.due)) / 86400000000000)

late[id] := days if {
	some id, loan in loans
	days := days_past(loan)
	days > 0
}

bucket(days) := "1-30" if days <= 30

bucket(days) := "31-90" if {
	days > 30
	days <= 90
}

bucket(days) := "90+" if days > 90

interest(loan) := round((loan.principal_minor * loan.rate) / 12)

payment(loan) := interest(loan) + ceil(loan.principal_minor / loan.months)

ltv(loan) := loan.principal_minor / loan.collateral_minor if loan.collateral_minor > 0

exposure := sum([l.principal_minor | some l in loans])

by_sector(sector) := sum([l.principal_minor | some l in loans; l.sector == sector])

sectors := {l.sector | some l in loans}

provision(id) := round(loans[id].principal_minor * object.get(params.provision, bucket(late[id]), 0))

emit contains {"name": "derived.loan.interest", "item": id, "value": interest(loan), "rule": "loan.interest"} if {
	some id, loan in loans
}

emit contains {"name": "derived.loan.payment", "item": id, "value": payment(loan), "rule": "loan.payment"} if {
	some id, loan in loans
}

emit contains {"name": "derived.loan.ltv", "item": id, "value": round(ltv(loan) * 1000) / 1000, "rule": "loan.ltv"} if {
	some id, loan in loans
}

emit contains {"name": "alarm.loan.under_collateral", "item": id, "value": ltv(loan), "rule": "loan.under_collateral"} if {
	some id, loan in loans
	ltv(loan) > params.max_ltv
}

emit contains {"name": "derived.loan.arrears", "item": id, "value": {"days": days, "bucket": bucket(days)}, "rule": "loan.arrears"} if {
	some id, days in late
}

emit contains {"name": "derived.loan.provision", "item": id, "value": provision(id), "rule": "loan.provision"} if {
	some id in object.keys(late)
}

emit contains {"name": "derived.loan.total_provision", "value": sum([provision(id) | some id in object.keys(late)]), "rule": "loan.total_provision"}

emit contains {"name": "derived.loan.exposure", "value": exposure, "rule": "loan.exposure"}

emit contains {"name": "derived.loan.sector", "item": s, "value": by_sector(s), "rule": "loan.sector_exposure"} if {
	some s in sectors
}

emit contains {"name": "alarm.loan.concentration", "item": s, "value": by_sector(s) / exposure, "rule": "loan.concentration"} if {
	some s in sectors
	by_sector(s) > exposure * params.max_share
}

emit contains {"name": "derived.loan.largest", "value": max([l.principal_minor | some l in loans]), "rule": "loan.largest"}

emit contains {"name": "derived.loan.smallest", "value": min([l.principal_minor | some l in loans]), "rule": "loan.smallest"}

emit contains {"name": "derived.loan.weighted_rate", "value": sum([(l.principal_minor * l.rate) | some l in loans]) / exposure, "rule": "loan.weighted_rate"} if {
	exposure > 0
}

emit contains {"name": "derived.loan.oldest", "value": max([d | some d in late]), "rule": "loan.oldest_arrears"}

emit contains {"name": "derived.loan.ranking", "value": array.slice(sort([l.principal_minor | some l in loans]), 0, 3), "rule": "loan.ranking"}

task contains {"name": "task.loan.remind", "item": id, "params": {"message": sprintf("payment %d days late", [days])}, "rule": "loan.remind"} if {
	some id, days in late
	days <= 30
}

task contains {"name": "task.loan.call", "item": id, "params": {"borrower": upper(loans[id].borrower)}, "rule": "loan.call"} if {
	some id, days in late
	days > 30
	days <= 90
}

task contains {"name": "task.loan.legal", "item": id, "params": {"claim_minor": loans[id].principal_minor + (interest(loans[id]) * ceil(days / 30))}, "rule": "loan.legal"} if {
	some id, days in late
	days > 90
}

task contains {"name": "task.loan.revalue", "item": id, "params": {}, "rule": "loan.revalue"} if {
	some id, loan in loans
	loan.sector == "property"
	ltv(loan) > 0.8
	not late[id]
}

task contains {"name": "task.loan.committee", "params": {"late": sort([id | some id in object.keys(late)]), "count": count(late)}, "rule": "loan.committee"} if {
	count(late) > count(loans) * 0.25
}
