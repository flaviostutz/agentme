# Engineering: manufacturing quality - tolerances, process statistics, defects and lot release.
package rules.t.c

import rego.v1

parts := input.facts.input.d.records.value

params := input.facts.input.d.params.value

deviation(p) := p.measured_mm - p.nominal_mm

in_tolerance(p) if abs(deviation(p)) <= p.tolerance_mm

out contains id if {
	some id, p in parts
	not in_tolerance(p)
}

lots := {p.lot | some p in parts}

lot_parts(lot) := [p | some p in parts; p.lot == lot]

yield_of(lot) := count([1 | some p in lot_parts(lot); in_tolerance(p)]) / count(lot_parts(lot))

lot_mean(lot) := sum([p.measured_mm | some p in lot_parts(lot)]) / count(lot_parts(lot))

variance(lot) := sum([((p.measured_mm - lot_mean(lot)) * (p.measured_mm - lot_mean(lot))) | some p in lot_parts(lot)]) / count(lot_parts(lot))

lot_range(lot) := max([p.measured_mm | some p in lot_parts(lot)]) - min([p.measured_mm | some p in lot_parts(lot)])

defects := {d | some p in parts; some d in p.defects}

defect_count(d) := count([1 | some p in parts; d in p.defects])

severity(p) := "critical" if "crack" in p.defects

severity(p) := "major" if {
	not "crack" in p.defects
	count(p.defects) > 1
}

severity(p) := "minor" if {
	not "crack" in p.defects
	count(p.defects) <= 1
}

emit contains {"name": "derived.qc.deviation", "item": id, "value": round(deviation(p) * 1000) / 1000, "rule": "qc.deviation"} if {
	some id, p in parts
}

emit contains {"name": "derived.qc.pass", "item": id, "value": true, "rule": "qc.pass"} if {
	some id, p in parts
	in_tolerance(p)
	count(p.defects) == 0
}

emit contains {"name": "alarm.qc.out", "item": id, "value": deviation(p), "rule": "qc.out_of_tolerance"} if {
	some id, p in parts
	not in_tolerance(p)
}

emit contains {"name": "derived.qc.severity", "item": id, "value": severity(p), "rule": "qc.severity"} if {
	some id, p in parts
	count(p.defects) > 0
}

emit contains {"name": "derived.qc.yield", "item": lot, "value": yield_of(lot), "rule": "qc.yield"} if {
	some lot in lots
}

emit contains {"name": "derived.qc.mean", "item": lot, "value": lot_mean(lot), "rule": "qc.lot_mean"} if {
	some lot in lots
}

emit contains {"name": "derived.qc.variance", "item": lot, "value": variance(lot), "rule": "qc.lot_variance"} if {
	some lot in lots
}

emit contains {"name": "derived.qc.range", "item": lot, "value": lot_range(lot), "rule": "qc.lot_range"} if {
	some lot in lots
}

emit contains {"name": "alarm.qc.spread", "item": lot, "value": variance(lot), "rule": "qc.spread"} if {
	some lot in lots
	variance(lot) > params.max_sigma * params.max_sigma
}

emit contains {"name": "derived.qc.defects", "item": d, "value": defect_count(d), "rule": "qc.defect_pareto"} if {
	some d in defects
}

emit contains {"name": "derived.qc.top_defect", "value": sort([d | some d in defects; defect_count(d) == max([defect_count(x) | some x in defects])]), "rule": "qc.top_defect"} if {
	count(defects) > 0
}

emit contains {"name": "derived.qc.ppm", "value": round((count(out) / count(parts)) * 1000000), "rule": "qc.ppm"} if {
	count(parts) > 0
}

emit contains {"name": "derived.qc.operators", "item": op, "value": count([1 | some id in out; parts[id].operator == op]), "rule": "qc.operator_rejects"} if {
	some p in parts
	op := p.operator
}

task contains {"name": "task.qc.scrap", "item": id, "params": {"serial": parts[id].serial}, "rule": "qc.scrap"} if {
	some id in out
	abs(deviation(parts[id])) > 2 * parts[id].tolerance_mm
}

task contains {"name": "task.qc.rework", "item": id, "params": {"remove_mm": deviation(p)}, "rule": "qc.rework"} if {
	some id, p in parts
	deviation(p) > p.tolerance_mm
	deviation(p) <= 2 * p.tolerance_mm
	not "crack" in p.defects
}

task contains {"name": "task.qc.hold", "item": lot, "params": {"yield_percent": round(yield_of(lot) * 100)}, "rule": "qc.hold_lot"} if {
	some lot in lots
	yield_of(lot) < params.min_yield
}

task contains {"name": "task.qc.release", "item": lot, "params": {"certificate": sprintf("COC-%s-%d", [lot, count(lot_parts(lot))])}, "rule": "qc.release_lot"} if {
	some lot in lots
	yield_of(lot) >= params.min_yield
}

task contains {"name": "task.qc.calibrate", "item": lot, "params": {"offset_mm": round((lot_mean(lot) - params.nominal_mm) * 1000) / 1000}, "rule": "qc.calibrate"} if {
	some lot in lots
	abs(lot_mean(lot) - params.nominal_mm) > params.max_offset
}

task contains {"name": "task.qc.serial", "item": id, "params": {"serial": p.serial}, "rule": "qc.bad_serial"} if {
	some id, p in parts
	not regex.match(`^SN\d{6}$`, p.serial)
}

task contains {"name": "task.qc.investigate", "params": {"lots": sort([lot | some lot in lots; some id in out; parts[id].lot == lot])}, "rule": "qc.investigate"} if {
	count(out) > count(parts) * 0.1
}
