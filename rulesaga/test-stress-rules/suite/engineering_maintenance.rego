# Engineering: equipment maintenance - wear, intervals, condition monitoring and work orders.
package rules.t.c

import rego.v1

assets := input.facts.input.d.records.value

params := input.facts.input.d.params.value

asof := time.parse_rfc3339_ns(params.asof)

idle_days(a) := floor((asof - time.parse_rfc3339_ns(a.last_service)) / ((24 * 3600) * 1000000000))

hours_left(a) := a.service_interval_h - (a.hours - a.hours_at_service)

wear(a) := (a.hours - a.hours_at_service) / a.service_interval_h

peak(a) := max(a.vibration_mm_s)

mean(a) := sum(a.vibration_mm_s) / count(a.vibration_mm_s)

rising(a) if {
	n := count(a.vibration_mm_s)
	n >= 3
	a.vibration_mm_s[n - 1] > a.vibration_mm_s[n - 2]
	a.vibration_mm_s[n - 2] > a.vibration_mm_s[n - 3]
}

zone(v) := "good" if v <= 2.8

zone(v) := "watch" if {
	v > 2.8
	v <= 7.1
}

zone(v) := "danger" if v > 7.1

critical(a) if a.criticality == "A"

due contains id if {
	some id, a in assets
	hours_left(a) <= 0
}

due contains id if {
	some id, a in assets
	idle_days(a) > params.max_days
}

health(a) := max([0, (100 - round(wear(a) * 50)) - round(peak(a) * 3)])

emit contains {"name": "derived.maint.hours_left", "item": id, "value": hours_left(a), "rule": "maint.hours_left"} if {
	some id, a in assets
}

emit contains {"name": "derived.maint.wear", "item": id, "value": round(wear(a) * 100), "rule": "maint.wear"} if {
	some id, a in assets
}

emit contains {"name": "derived.maint.days", "item": id, "value": idle_days(a), "rule": "maint.days_since_service"} if {
	some id, a in assets
}

emit contains {"name": "derived.maint.peak", "item": id, "value": peak(a), "rule": "maint.peak_vibration"} if {
	some id, a in assets
}

emit contains {"name": "derived.maint.mean", "item": id, "value": mean(a), "rule": "maint.mean_vibration"} if {
	some id, a in assets
}

emit contains {"name": "derived.maint.zone", "item": id, "value": zone(peak(a)), "rule": "maint.vibration_zone"} if {
	some id, a in assets
}

emit contains {"name": "derived.maint.health", "item": id, "value": health(a), "rule": "maint.health"} if {
	some id, a in assets
}

emit contains {"name": "alarm.maint.trend", "item": id, "value": a.vibration_mm_s, "rule": "maint.rising_trend"} if {
	some id, a in assets
	rising(a)
}

emit contains {"name": "alarm.maint.temperature", "item": id, "value": a.temperature_c - a.max_temperature_c, "rule": "maint.overheating"} if {
	some id, a in assets
	a.temperature_c > a.max_temperature_c
}

emit contains {"name": "derived.maint.worst", "value": min([health(a) | some a in assets]), "rule": "maint.worst_health"}

emit contains {"name": "derived.maint.availability", "value": count([1 | some a in assets; a.status == "running"]) / count(assets), "rule": "maint.availability"} if {
	count(assets) > 0
}

emit contains {"name": "derived.maint.backlog", "value": sort([assets[id].tag | some id in due]), "rule": "maint.backlog"}

emit contains {"name": "alarm.maint.tag", "item": id, "value": a.tag, "rule": "maint.tag_format"} if {
	some id, a in assets
	not regex.match(`^[A-Z]{1,3}-\d{3}[A-Z]?$`, a.tag)
}

task contains {"name": "task.maint.service", "item": id, "params": {"tag": assets[id].tag, "overdue_h": max([0, 0 - hours_left(assets[id])])}, "rule": "maint.service"} if {
	some id in due
}

task contains {"name": "task.maint.shutdown", "item": id, "params": {"reason": sprintf("vibration %.1f mm/s", [peak(a)])}, "rule": "maint.shutdown"} if {
	some id, a in assets
	zone(peak(a)) == "danger"
	a.status == "running"
}

task contains {"name": "task.maint.inspect", "item": id, "params": {"priority": a.criticality}, "rule": "maint.inspect"} if {
	some id, a in assets
	zone(peak(a)) == "watch"
	not id in due
}

task contains {"name": "task.maint.expedite", "item": id, "params": {}, "rule": "maint.expedite"} if {
	some id in due
	critical(assets[id])
}

task contains {"name": "task.maint.order_parts", "item": part, "params": {"quantity": count([1 | some id in due; part in assets[id].parts])}, "rule": "maint.order_parts"} if {
	some id in due
	some part in assets[id].parts
}

task contains {"name": "task.maint.schedule", "item": id, "params": {"date": time.date(time.add_date(asof, 0, 0, max([1, floor(hours_left(a) / 24)])))}, "rule": "maint.schedule"} if {
	some id, a in assets
	not id in due
}

task contains {"name": "task.maint.lubricate", "item": id, "params": {"tag": lower(a.tag)}, "rule": "maint.lubricate"} if {
	some id, a in assets
	wear(a) > 0.5
	a.temperature_c > a.max_temperature_c - 10
}
