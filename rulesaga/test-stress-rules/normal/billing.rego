# Subscription billing: the invoice of the period from seats and usage, and how overdue invoices are chased.
package rules.t.c

import rego.v1

account := input.facts.input.billing.account.value

today := time.parse_rfc3339_ns(input.facts.input.billing.clock.value.now)

plans := {
	"starter": {"seat_minor": 900, "included_units": 1000, "unit_price": 0.4},
	"team": {"seat_minor": 1500, "included_units": 10000, "unit_price": 0.25},
	"enterprise": {"seat_minor": 2500, "included_units": 100000, "unit_price": 0.1},
}

plan := plans[account.plan]

active_seats := count([s | some s in account.seats; s.active])

used := sum([u.units | some u in account.usage])

extra_units := max([0, used - plan.included_units])

seat_charge := active_seats * plan.seat_minor

usage_charge := round(extra_units * plan.unit_price)

subtotal := seat_charge + usage_charge

default yearly_discount := 0

yearly_discount := round(subtotal * 0.15) if account.cycle == "yearly"

tax := round((subtotal - yearly_discount) * account.tax_rate)

total := (subtotal - yearly_discount) + tax

days_late(invoice) := floor((today - time.parse_rfc3339_ns(invoice.due)) / ((24 * 3600) * 1000000000))

overdue[id] := days if {
	some id, invoice in account.invoices
	invoice.status == "open"
	days := days_late(invoice)
	days > 0
}

stage(days) := "reminder" if days <= 7

stage(days) := "warning" if {
	days > 7
	days <= 30
}

stage(days) := "collection" if days > 30

owed := sum([account.invoices[id].amount_minor | some id in object.keys(overdue)])

default suspended := false

suspended if {
	some days in overdue
	days > 30
	not account.vip
}

admins := {lower(s.email) | some s in account.seats; s.role == "admin"; s.active}

emit contains {"name": "derived.billing.invoice", "value": {"seats": active_seats, "units": used, "subtotal_minor": subtotal, "discount_minor": yearly_discount, "tax_minor": tax, "total_minor": total}, "rule": "billing.invoice"}

emit contains {"name": "derived.billing.overdue", "item": id, "value": {"days": days, "stage": stage(days)}, "rule": "billing.overdue"} if {
	some id, days in overdue
}

emit contains {"name": "derived.billing.status", "value": {"suspended": suspended, "owed_minor": owed}, "rule": "billing.status"}

emit contains {"name": "alarm.billing.heavy_usage", "value": {"times_included": used / plan.included_units}, "rule": "billing.heavy_usage"} if {
	used > plan.included_units * 1.5
}

emit contains {"name": "timer.billing.next_check", "value": {"at": time.add_date(today, 0, 0, 7)}, "rule": "billing.next_check"} if {
	count(overdue) > 0
}

task contains {"name": "task.billing.charge", "params": {"amount_minor": total, "period": substring(input.facts.input.billing.clock.value.now, 0, 7)}, "rule": "billing.charge"} if {
	total > 0
	not suspended
}

task contains {"name": "task.billing.notify", "item": id, "params": {"to": sort([e | some e in admins]), "template": concat("_", ["overdue", stage(days)])}, "rule": "billing.notify"} if {
	some id, days in overdue
}

task contains {"name": "task.billing.suspend", "params": {"company": account.company}, "rule": "billing.suspend"} if {
	suspended
}

task contains {"name": "task.billing.upsell", "params": {"company": account.company, "domains": sort([d | some e in admins; d := split(e, "@")[1]])}, "rule": "billing.upsell"} if {
	account.plan != "enterprise"
	used > plan.included_units * 2
}
