# Engineering: electrical distribution - circuit loading, voltage drop, protection and balancing.
package rules.t.c

import rego.v1

circuits := input.facts.input.d.records.value

params := input.facts.input.d.params.value

current(c) := c.power_w / (c.voltage_v * c.power_factor) if c.phase_count == 1

current(c) := c.power_w / ((c.voltage_v * c.power_factor) * 1.732) if c.phase_count == 3

resistance(c) := (0.0172 * c.length_m) / c.section_mm2

drop_v(c) := (2 * current(c)) * resistance(c)

drop_pct(c) := (drop_v(c) / c.voltage_v) * 100

ampacity := {"1.5": 17.5, "2.5": 24, "4": 32, "6": 41, "10": 57, "16": 76}

capacity(c) := ampacity[format_key(c.section_mm2)]

format_key(s) := sprintf("%v", [s])

sections := [1.5, 2.5, 4, 6, 10, 16]

next_section(c) := min([s | some s in sections; s > c.section_mm2])

overloaded contains id if {
	some id, c in circuits
	current(c) > capacity(c)
}

panels := {c.panel | some c in circuits}

panel_load(p) := sum([c.power_w | some c in circuits; c.panel == p])

phase_load(p, ph) := sum([c.power_w | some c in circuits; c.panel == p; c.phase == ph])

imbalance(p) := (max(loads) - min(loads)) / max(loads) if {
	loads := [phase_load(p, ph) | some ph in ["L1", "L2", "L3"]]
	max(loads) > 0
}

emit contains {"name": "derived.elec.current", "item": id, "value": round(current(c) * 100) / 100, "rule": "elec.current"} if {
	some id, c in circuits
}

emit contains {"name": "derived.elec.drop", "item": id, "value": drop_pct(c), "rule": "elec.voltage_drop"} if {
	some id, c in circuits
}

emit contains {"name": "derived.elec.capacity", "item": id, "value": capacity(c), "rule": "elec.capacity"} if {
	some id, c in circuits
}

emit contains {"name": "derived.elec.loading", "item": id, "value": round((current(c) / capacity(c)) * 100), "rule": "elec.loading"} if {
	some id, c in circuits
}

emit contains {"name": "alarm.elec.overload", "item": id, "value": current(c) - capacity(c), "rule": "elec.overload"} if {
	some id, c in circuits
	current(c) > capacity(c)
}

emit contains {"name": "alarm.elec.drop", "item": id, "value": drop_pct(c), "rule": "elec.excess_drop"} if {
	some id, c in circuits
	drop_pct(c) > params.max_drop_pct
}

emit contains {"name": "alarm.elec.breaker", "item": id, "value": c.breaker_a, "rule": "elec.breaker_too_large"} if {
	some id, c in circuits
	c.breaker_a > capacity(c)
}

emit contains {"name": "alarm.elec.nuisance", "item": id, "value": c.breaker_a, "rule": "elec.breaker_too_small"} if {
	some id, c in circuits
	c.breaker_a < current(c)
}

emit contains {"name": "derived.elec.panel", "item": p, "value": panel_load(p), "rule": "elec.panel_load"} if {
	some p in panels
}

emit contains {"name": "derived.elec.imbalance", "item": p, "value": imbalance(p), "rule": "elec.imbalance"} if {
	some p in panels
}

emit contains {"name": "derived.elec.demand", "value": (sum([c.power_w | some c in circuits]) * params.demand_factor) / 1000, "rule": "elec.demand_kw"}

emit contains {"name": "derived.elec.losses", "value": sum([((current(c) * current(c)) * resistance(c)) | some c in circuits]), "rule": "elec.losses"}

emit contains {"name": "derived.elec.longest", "value": max([c.length_m | some c in circuits]), "rule": "elec.longest_run"}

emit contains {"name": "derived.elec.schedule", "item": p, "value": sort([c.label | some c in circuits; c.panel == p]), "rule": "elec.panel_schedule"} if {
	some p in panels
}

task contains {"name": "task.elec.upsize", "item": id, "params": {"section_mm2": next_section(circuits[id])}, "rule": "elec.upsize_cable"} if {
	some id in overloaded
}

task contains {"name": "task.elec.rebalance", "item": p, "params": {"percent": round(imbalance(p) * 100)}, "rule": "elec.rebalance"} if {
	some p in panels
	imbalance(p) > params.max_imbalance
}

task contains {"name": "task.elec.rcd", "item": id, "params": {"label": upper(c.label)}, "rule": "elec.add_rcd"} if {
	some id, c in circuits
	contains(lower(c.label), "socket")
	not c.rcd
}

task contains {"name": "task.elec.label", "item": id, "params": {"label": c.label}, "rule": "elec.relabel"} if {
	some id, c in circuits
	not regex.match(`^[\p{L}0-9 -]{3,}$`, c.label)
}

task contains {"name": "task.elec.transformer", "params": {"kva": ceil((sum([c.power_w | some c in circuits]) * params.demand_factor) / 900)}, "rule": "elec.transformer"} if {
	sum([c.power_w | some c in circuits]) * params.demand_factor > params.transformer_w
}

task contains {"name": "task.elec.certify", "params": {"panels": sort([p | some p in panels])}, "rule": "elec.certify"} if {
	count(overloaded) == 0
}
