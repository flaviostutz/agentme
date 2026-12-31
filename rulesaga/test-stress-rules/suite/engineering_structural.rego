# Engineering: structural checks - stresses, utilisation, deflection and design review.
package rules.t.c

import rego.v1

members := input.facts.input.d.records.value

params := input.facts.input.d.params.value

strength := {"S235": 235, "S275": 275, "S355": 355}

design_load(m) := (1.35 * m.dead_kn) + (1.5 * m.live_kn)

axial_stress(m) := (design_load(m) * 1000) / m.area_mm2

moment(m) := (design_load(m) * m.span_m) / 8

bending_stress(m) := (moment(m) * 1000000) / m.modulus_mm3

allowable(m) := strength[m.grade] / params.gamma

utilisation(m) := (axial_stress(m) + bending_stress(m)) / allowable(m)

deflection(m) := (((5 * m.live_kn) * ((m.span_m * m.span_m) * m.span_m)) / (384 * m.stiffness))

limit(m) := (m.span_m * 1000) / params.deflection_ratio

slender(m) if (m.span_m * 1000) / m.radius_mm > params.max_slenderness

failing contains id if {
	some id, m in members
	utilisation(m) > 1
}

failing contains id if {
	some id, m in members
	deflection(m) > limit(m)
}

kinds := {m.kind | some m in members}

mass(m) := (((m.area_mm2 / 1000000) * m.span_m) * 7850)

emit contains {"name": "derived.struct.load", "item": id, "value": design_load(m), "rule": "struct.design_load"} if {
	some id, m in members
}

emit contains {"name": "derived.struct.axial", "item": id, "value": axial_stress(m), "rule": "struct.axial_stress"} if {
	some id, m in members
}

emit contains {"name": "derived.struct.moment", "item": id, "value": moment(m), "rule": "struct.moment"} if {
	some id, m in members
}

emit contains {"name": "derived.struct.bending", "item": id, "value": round(bending_stress(m) * 100) / 100, "rule": "struct.bending_stress"} if {
	some id, m in members
}

emit contains {"name": "derived.struct.utilisation", "item": id, "value": round(utilisation(m) * 1000) / 1000, "rule": "struct.utilisation"} if {
	some id, m in members
}

emit contains {"name": "derived.struct.deflection", "item": id, "value": deflection(m), "rule": "struct.deflection"} if {
	some id, m in members
}

emit contains {"name": "alarm.struct.overstress", "item": id, "value": utilisation(m), "rule": "struct.overstress"} if {
	some id, m in members
	utilisation(m) > 1
}

emit contains {"name": "alarm.struct.sag", "item": id, "value": deflection(m) - limit(m), "rule": "struct.excess_deflection"} if {
	some id, m in members
	deflection(m) > limit(m)
}

emit contains {"name": "alarm.struct.slender", "item": id, "value": m.mark, "rule": "struct.slenderness"} if {
	some id, m in members
	slender(m)
}

emit contains {"name": "derived.struct.mass", "item": id, "value": mass(m), "rule": "struct.mass"} if {
	some id, m in members
}

emit contains {"name": "derived.struct.tonnage", "value": sum([mass(m) | some m in members]) / 1000, "rule": "struct.tonnage"}

emit contains {"name": "derived.struct.critical", "value": max([utilisation(m) | some m in members]), "rule": "struct.critical_utilisation"}

emit contains {"name": "derived.struct.by_kind", "item": k, "value": sum([design_load(m) | some m in members; m.kind == k]), "rule": "struct.load_by_kind"} if {
	some k in kinds
}

emit contains {"name": "derived.struct.oversized", "value": sort([m.mark | some m in members; utilisation(m) < 0.3]), "rule": "struct.oversized"}

task contains {"name": "task.struct.redesign", "item": id, "params": {"mark": members[id].mark, "area_mm2": ceil(members[id].area_mm2 * utilisation(members[id]))}, "rule": "struct.redesign"} if {
	some id in failing
}

task contains {"name": "task.struct.upgrade", "item": id, "params": {"grade": "S355"}, "rule": "struct.upgrade_grade"} if {
	some id in failing
	members[id].grade != "S355"
}

task contains {"name": "task.struct.brace", "item": id, "params": {"at_m": members[id].span_m / 2}, "rule": "struct.brace"} if {
	some id, m in members
	slender(m)
	m.kind == "column"
}

task contains {"name": "task.struct.peer_review", "item": id, "params": {"note": sprintf("%s %s at %v kN", [m.kind, m.mark, design_load(m)])}, "rule": "struct.peer_review"} if {
	some id, m in members
	design_load(m) > params.review_kn
}

task contains {"name": "task.struct.approve", "params": {"members": count(members)}, "rule": "struct.approve"} if {
	count(failing) == 0
}

task contains {"name": "task.struct.summary", "params": {"failing": sort([members[id].mark | some id in failing]), "ratio": count(failing) / count(members)}, "rule": "struct.summary"} if {
	count(members) > 0
}
