# Engineering: service operations - SLOs, error budgets, capacity, incidents and deploy gates.
package rules.t.c

import rego.v1

services := input.facts.input.d.records.value

params := input.facts.input.d.params.value

asof := time.parse_rfc3339_ns(params.asof)

error_rate(s) := s.errors / s.requests if s.requests > 0

availability(s) := 1 - error_rate(s)

budget(s) := s.requests * (1 - s.slo)

budget_left(s) := 1 - (s.errors / budget(s)) if budget(s) > 0

burning(s) if error_rate(s) > (1 - s.slo) * params.burn_factor

percentile(s, q) := ordered[floor((count(ordered) - 1) * q)] if ordered := sort(s.latency_ms)

headroom(s) := 1 - (s.peak_rps / (s.replicas * s.rps_per_replica))

needed(s) := ceil(s.peak_rps / (s.rps_per_replica * params.target_load))

tiers := {s.tier | some s in services}

breaching contains id if {
	some id, s in services
	availability(s) < s.slo
}

age_h(s) := (asof - time.parse_rfc3339_ns(s.last_deploy)) / 3600000000000

semver_old(s) if semver.compare(s.version, params.min_version) < 0

emit contains {"name": "derived.sre.availability", "item": id, "value": availability(s), "rule": "sre.availability"} if {
	some id, s in services
}

emit contains {"name": "derived.sre.budget", "item": id, "value": round(budget_left(s) * 100), "rule": "sre.error_budget"} if {
	some id, s in services
}

emit contains {"name": "derived.sre.p50", "item": id, "value": percentile(s, 0.5), "rule": "sre.p50"} if {
	some id, s in services
}

emit contains {"name": "derived.sre.p95", "item": id, "value": percentile(s, 0.95), "rule": "sre.p95"} if {
	some id, s in services
}

emit contains {"name": "alarm.sre.latency", "item": id, "value": percentile(s, 0.95), "rule": "sre.slow"} if {
	some id, s in services
	percentile(s, 0.95) > s.latency_slo_ms
}

emit contains {"name": "alarm.sre.burn", "item": id, "value": error_rate(s) / (1 - s.slo), "rule": "sre.burn_rate"} if {
	some id, s in services
	s.slo < 1
	burning(s)
}

emit contains {"name": "derived.sre.headroom", "item": id, "value": headroom(s), "rule": "sre.headroom"} if {
	some id, s in services
}

emit contains {"name": "derived.sre.replicas", "item": id, "value": max([params.min_replicas, needed(s)]), "rule": "sre.replicas_needed"} if {
	some id, s in services
}

emit contains {"name": "derived.sre.tier", "item": t, "value": min([availability(s) | some s in services; s.tier == t]), "rule": "sre.tier_availability"} if {
	some t in tiers
}

emit contains {"name": "derived.sre.requests", "value": sum([s.requests | some s in services]), "rule": "sre.total_requests"}

emit contains {"name": "derived.sre.worst", "value": sort([services[id].name | some id in breaching]), "rule": "sre.breaching"}

emit contains {"name": "alarm.sre.version", "item": id, "value": s.version, "rule": "sre.old_version"} if {
	some id, s in services
	semver_old(s)
}

emit contains {"name": "alarm.sre.name", "item": id, "value": s.name, "rule": "sre.naming"} if {
	some id, s in services
	not regex.match(`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`, s.name)
}

task contains {"name": "task.sre.page", "item": id, "params": {"service": s.name, "rate": sprintf("%.2f%%", [error_rate(s) * 100])}, "rule": "sre.page"} if {
	some id, s in services
	burning(s)
	s.tier == 1
}

task contains {"name": "task.sre.ticket", "item": id, "params": {"service": s.name}, "rule": "sre.ticket"} if {
	some id, s in services
	availability(s) < s.slo
	s.tier > 1
}

task contains {"name": "task.sre.freeze", "item": id, "params": {"budget_percent": floor(budget_left(s) * 100)}, "rule": "sre.freeze_deploys"} if {
	some id, s in services
	budget_left(s) <= 0
}

task contains {"name": "task.sre.scale", "item": id, "params": {"from": s.replicas, "to": needed(s)}, "rule": "sre.scale_up"} if {
	some id, s in services
	needed(s) > s.replicas
}

task contains {"name": "task.sre.shrink", "item": id, "params": {"to": max([params.min_replicas, needed(s)])}, "rule": "sre.scale_down"} if {
	some id, s in services
	headroom(s) > 0.7
	s.replicas > params.min_replicas
}

task contains {"name": "task.sre.redeploy", "item": id, "params": {"age_days": floor(age_h(s) / 24)}, "rule": "sre.stale_deploy"} if {
	some id, s in services
	age_h(s) > params.max_age_h
}

task contains {"name": "task.sre.runbook", "item": id, "params": {"url": concat("/", ["https://runbooks.example.com", lower(s.team), s.name])}, "rule": "sre.runbook"} if {
	some id, s in services
	id in breaching
}
