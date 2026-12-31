# Loan underwriting: eligibility of each applicant, affordability, pricing and the next step of the application.
package rules.t.c

import rego.v1

application := input.facts.input.lending.application

policy := input.facts.input.lending.policy

applicants[id] := person if person := application.value.applicants[id]

total_income := sum([p.monthly_income | some p in applicants])

total_debt := sum([d.monthly_payment | some d in application.value.debts])

monthly_rate := policy.value.base_rate + object.get(policy.value.spread_by_grade, grade, 0.02)

grade := "A" if {
	worst_score >= 750
} else := "B" if {
	worst_score >= 650
} else := "C" if {
	worst_score >= 550
} else := "D"

worst_score := min([p.score | some p in applicants])

installment := ceil((application.value.amount_minor / application.value.months) + (application.value.amount_minor * monthly_rate))

commitment := (total_debt + installment) / total_income if total_income > 0

age_ok(p) if {
	p.age >= 18
	p.age + floor(application.value.months / 12) <= 75
}

blocked contains id if {
	some id, p in applicants
	not age_ok(p)
}

blocked contains id if {
	some id, p in applicants
	p.document in policy.value.blocked_documents
}

missing_documents[id] := missing if {
	some id, p in applicants
	required := {d | some d in policy.value.required_documents[p.employment]}
	missing := required - {d | some d in p.documents}
	count(missing) > 0
}

default decision := "manual_review"

decision := "rejected" if count(blocked) > 0

decision := "rejected" if {
	count(blocked) == 0
	grade == "D"
}

decision := "approved" if {
	count(blocked) == 0
	grade in {"A", "B"}
	commitment <= policy.value.max_commitment
	count(missing_documents) == 0
}

emit contains {"name": "derived.lending.grade", "value": {"grade": grade, "score": worst_score}, "rule": "lending.grade_application"}

emit contains {"name": "derived.lending.offer", "value": {"installment_minor": installment, "monthly_rate": monthly_rate, "total_minor": installment * application.value.months}, "rule": "lending.price_offer"} if {
	decision != "rejected"
}

emit contains {"name": "derived.lending.decision", "value": {"outcome": decision}, "rule": "lending.decide"}

emit contains {"name": "alarm.lending.high_commitment", "value": {"percent": round(commitment * 100)}, "rule": "lending.high_commitment"} if {
	commitment > policy.value.max_commitment
}

emit contains {"name": "goal.lending.closed", "value": {"outcome": decision}, "rule": "lending.closed"} if {
	decision in {"approved", "rejected"}
}

task contains {"name": "task.lending.request_document", "item": id, "params": {"documents": sort([d | some d in missing])}, "rule": "lending.ask_documents"} if {
	some id, missing in missing_documents
	not id in blocked
}

task contains {"name": "task.lending.analyst_review", "params": {"applicants": sort([p.name | some p in applicants]), "amount_minor": application.value.amount_minor}, "rule": "lending.review"} if {
	decision == "manual_review"
	count(missing_documents) == 0
}

task contains {"name": "task.lending.send_contract", "item": id, "params": {"email": lower(p.email), "installment_minor": installment}, "rule": "lending.contract"} if {
	decision == "approved"
	some id, p in applicants
	regex.match(`^[^@\s]+@[^@\s]+\.[a-z]{2,}$`, lower(p.email))
}
