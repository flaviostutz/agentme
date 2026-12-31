# Finance: payroll and tax - gross to net, brackets, benefits and filings.
package rules.t.c

import rego.v1

staff := input.facts.input.d.records.value

params := input.facts.input.d.params.value

overtime_pay(p) := round(((p.salary_minor / 220) * 1.5) * p.overtime_hours)

gross(p) := p.salary_minor + overtime_pay(p)

pension(p) := min([round(gross(p) * 0.11), params.pension_cap])

taxable(p) := max([0, (gross(p) - pension(p)) - (p.dependents * params.dependent_allowance)])

tax(p) := sum([slice |
	some b in params.brackets
	taxable(p) > b.from
	slice := round((min([taxable(p), b.to]) - b.from) * b.rate)
])

net(p) := (gross(p) - pension(p)) - tax(p)

tenure(p) := (params.year - to_number(split(p.hired, "-")[0]))

bonus(p) := round(p.salary_minor * object.get(params.bonus, p.rating, 0))

departments := {p.department | some p in staff}

cost(d) := sum([gross(p) | some p in staff; p.department == d])

headcount(d) := count([1 | some p in staff; p.department == d])

emit contains {"name": "derived.payroll.gross", "item": id, "value": gross(p), "rule": "payroll.gross"} if {
	some id, p in staff
}

emit contains {"name": "derived.payroll.overtime", "item": id, "value": overtime_pay(p), "rule": "payroll.overtime"} if {
	some id, p in staff
	p.overtime_hours > 0
}

emit contains {"name": "derived.payroll.pension", "item": id, "value": pension(p), "rule": "payroll.pension"} if {
	some id, p in staff
}

emit contains {"name": "derived.payroll.taxable", "item": id, "value": taxable(p), "rule": "payroll.taxable"} if {
	some id, p in staff
}

emit contains {"name": "derived.payroll.tax", "item": id, "value": tax(p), "rule": "payroll.tax"} if {
	some id, p in staff
}

emit contains {"name": "derived.payroll.net", "item": id, "value": net(p), "rule": "payroll.net"} if {
	some id, p in staff
}

emit contains {"name": "derived.payroll.effective", "item": id, "value": round((tax(p) / gross(p)) * 10000) / 100, "rule": "payroll.effective_rate"} if {
	some id, p in staff
	gross(p) > 0
}

emit contains {"name": "derived.payroll.tenure", "item": id, "value": tenure(p), "rule": "payroll.tenure"} if {
	some id, p in staff
}

emit contains {"name": "derived.payroll.vacation", "item": id, "value": 22 + min([floor(tenure(p) / 5), 5]), "rule": "payroll.vacation_days"} if {
	some id, p in staff
}

emit contains {"name": "derived.payroll.department", "item": d, "value": {"cost": cost(d), "people": headcount(d), "average": floor(cost(d) / headcount(d))}, "rule": "payroll.department_cost"} if {
	some d in departments
}

emit contains {"name": "derived.payroll.total_tax", "value": sum([tax(p) | some p in staff]), "rule": "payroll.total_tax"}

emit contains {"name": "derived.payroll.top_earner", "value": max([gross(p) | some p in staff]), "rule": "payroll.top_earner"}

emit contains {"name": "derived.payroll.pay_gap", "value": max([p.salary_minor | some p in staff]) / min([p.salary_minor | some p in staff]), "rule": "payroll.pay_ratio"} if {
	count(staff) > 0
}

emit contains {"name": "alarm.payroll.overtime", "item": id, "value": p.overtime_hours, "rule": "payroll.overtime_limit"} if {
	some id, p in staff
	p.overtime_hours > params.max_overtime
}

emit contains {"name": "alarm.payroll.budget", "item": d, "value": cost(d) - params.department_budget, "rule": "payroll.budget"} if {
	some d in departments
	cost(d) > params.department_budget
}

task contains {"name": "task.payroll.transfer", "item": id, "params": {"amount_minor": net(p), "name": upper(p.name)}, "rule": "payroll.transfer"} if {
	some id, p in staff
	net(p) > 0
}

task contains {"name": "task.payroll.bonus", "item": id, "params": {"amount_minor": bonus(p)}, "rule": "payroll.bonus"} if {
	some id, p in staff
	bonus(p) > 0
	tenure(p) >= 1
}

task contains {"name": "task.payroll.slip", "item": id, "params": {"file": sprintf("%s_%d_%d.pdf", [lower(p.department), params.year, net(p)])}, "rule": "payroll.slip"} if {
	some id, p in staff
}

task contains {"name": "task.payroll.manager_review", "item": d, "params": {"people": sort([p.name | some p in staff; p.department == d; p.overtime_hours > params.max_overtime])}, "rule": "payroll.manager_review"} if {
	some d in departments
	count([1 | some p in staff; p.department == d; p.overtime_hours > params.max_overtime]) > 0
}

task contains {"name": "task.payroll.filing", "params": {"tax_minor": sum([tax(p) | some p in staff]), "people": count(staff)}, "rule": "payroll.filing"}
