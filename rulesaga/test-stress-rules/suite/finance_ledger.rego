# Finance: general ledger - journal validation, balances, reconciliation and period close.
package rules.t.c

import rego.v1

entries := input.facts.input.d.records.value

params := input.facts.input.d.params.value

debits(account) := sum([e.amount_minor | some e in entries; e.account == account; e.side == "debit"])

credits(account) := sum([e.amount_minor | some e in entries; e.account == account; e.side == "credit"])

balance(account) := debits(account) - credits(account)

accounts := {e.account | some e in entries}

journals := {e.journal | some e in entries}

journal_gap(j) := sum([e.amount_minor | some e in entries; e.journal == j; e.side == "debit"]) - sum([e.amount_minor | some e in entries; e.journal == j; e.side == "credit"])

unbalanced contains j if {
	some j in journals
	journal_gap(j) != 0
}

total_debit := sum([e.amount_minor | some e in entries; e.side == "debit"])

total_credit := sum([e.amount_minor | some e in entries; e.side == "credit"])

class(account) := "asset" if startswith(account, "1")

class(account) := "liability" if startswith(account, "2")

class(account) := "revenue" if startswith(account, "4")

class(account) := "expense" if startswith(account, "6")

class_total(c) := sum([balance(a) | some a in accounts; class(a) == c])

period(e) := substring(e.booked, 0, 7)

duplicates contains id if {
	some id, e in entries
	some other, f in entries
	id != other
	e.reference == f.reference
	e.amount_minor == f.amount_minor
	e.side == f.side
}

emit contains {"name": "derived.ledger.balance", "item": a, "value": balance(a), "rule": "ledger.balance"} if {
	some a in accounts
}

emit contains {"name": "derived.ledger.class", "item": a, "value": class(a), "rule": "ledger.class"} if {
	some a in accounts
}

emit contains {"name": "derived.ledger.trial", "value": {"debit": total_debit, "credit": total_credit, "difference": total_debit - total_credit}, "rule": "ledger.trial_balance"}

emit contains {"name": "alarm.ledger.unbalanced", "item": j, "value": journal_gap(j), "rule": "ledger.unbalanced"} if {
	some j in unbalanced
}

emit contains {"name": "derived.ledger.assets", "value": class_total("asset"), "rule": "ledger.assets"}

emit contains {"name": "derived.ledger.liabilities", "value": class_total("liability"), "rule": "ledger.liabilities"}

emit contains {"name": "derived.ledger.profit", "value": 0 - (class_total("revenue") + class_total("expense")), "rule": "ledger.profit"}

emit contains {"name": "derived.ledger.margin", "value": (0 - (class_total("revenue") + class_total("expense"))) / abs(class_total("revenue")), "rule": "ledger.margin"} if {
	class_total("revenue") != 0
}

emit contains {"name": "alarm.ledger.duplicate", "item": id, "value": entries[id].reference, "rule": "ledger.duplicate"} if {
	some id in duplicates
}

emit contains {"name": "derived.ledger.period", "item": p, "value": count([1 | some e in entries; period(e) == p]), "rule": "ledger.period_count"} if {
	some e in entries
	p := period(e)
}

emit contains {"name": "alarm.ledger.late_posting", "item": id, "value": e.booked, "rule": "ledger.late_posting"} if {
	some id, e in entries
	e.booked > params.close_date
}

emit contains {"name": "alarm.ledger.bad_reference", "item": id, "value": e.reference, "rule": "ledger.reference_format"} if {
	some id, e in entries
	not regex.match(`^[A-Z]{3}-\d{4}$`, e.reference)
}

emit contains {"name": "derived.ledger.biggest", "value": max({e.amount_minor | some e in entries}), "rule": "ledger.biggest"}

emit contains {"name": "derived.ledger.round", "value": count([1 | some e in entries; e.amount_minor % 10000 == 0]), "rule": "ledger.round_entries"}

task contains {"name": "task.ledger.approve", "item": id, "params": {"amount_minor": e.amount_minor}, "rule": "ledger.approve_large"} if {
	some id, e in entries
	e.amount_minor > params.approval_limit
}

task contains {"name": "task.ledger.investigate", "item": j, "params": {"gap_minor": abs(journal_gap(j))}, "rule": "ledger.investigate"} if {
	some j in unbalanced
}

task contains {"name": "task.ledger.reconcile", "item": a, "params": {"account": a, "balance_minor": balance(a)}, "rule": "ledger.reconcile"} if {
	some a in accounts
	class(a) in {"asset", "liability"}
	balance(a) != 0
}

task contains {"name": "task.ledger.close", "params": {"period": substring(params.close_date, 0, 7)}, "rule": "ledger.close"} if {
	count(unbalanced) == 0
}

task contains {"name": "task.ledger.document", "item": id, "params": {"note": concat(" ", [e.account, e.side, e.reference])}, "rule": "ledger.document"} if {
	some id, e in entries
	e.document == ""
}

task contains {"name": "task.ledger.review_accounts", "params": {"accounts": sort([a | some a in accounts; abs(balance(a)) > params.approval_limit])}, "rule": "ledger.review_accounts"}
