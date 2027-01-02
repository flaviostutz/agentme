"""Read-only views for operators: stuck sessions, task explanation and metrics."""

from collections import Counter
from typing import Any

from temposaga.app.evaluation.views import State, is_open, issues_of, project, sources
from temposaga.app.facts.catalog import Catalog
from temposaga.app.saga.step import Step, kinds, step_of


def facts_of(state: State, catalog: Catalog) -> dict[str, Any]:
    """Current facts of a session, as rules read them."""
    return project(state, catalog, state["outputs"], state["timers"])


def sources_of(state: State) -> dict[str, dict[str, Any]]:
    """Which rules produced each conclusion of a session, and the goal that stopped them."""
    return sources(state, state["outputs"], state["timers"])


def stuck(state: State, catalog: Catalog, now: int) -> list[str]:
    """Reasons why a session needs attention; empty when it is healthy or completed."""
    if state["completed"]:
        return []
    reasons = [f"issue {name} {key}" for name, items in issues_of(state, catalog).items() for key in items]
    waiting = False
    if state.get("paused") or state.get("blocked"):
        return reasons  # held on purpose: nothing is late or dead
    for instance in state["instances"].values():
        task = catalog.tasks[instance["type"]]
        if instance["retired"]:
            if is_open(instance, catalog):
                waiting = True
                if now - instance["retired_at"] > task.max_age:
                    reasons.append(f"overdue cleanup {instance['id']}")
        elif "completed" not in kinds(instance):
            waiting = True
            if now - instance["created_at"] > task.max_age:
                reasons.append(f"overdue task {instance['id']}")
    timers = any(t.get("fired_at") is None for items in state["timers"].values() for t in items.values())
    if state["facts"] and not state["sealed"] and not waiting and not timers:
        reasons.append("dead end: no pending work, no running timer and no goal")
    return reasons


def explain(state: State, catalog: Catalog, instance_id: str) -> dict[str, Any]:
    """Answer why a task exists and what happened to it."""
    instance = state["instances"].get(instance_id)
    if instance is None:
        return {}
    return {
        "id": instance_id,
        "type": instance["type"],
        "rule": instance["rule"],
        "key_facts": instance["keys"],
        "retired": instance["retired"],
        "reason": instance["reason"],
        "next_step": str(step_of(instance, catalog.tasks[instance["type"]])),
        "evidence": instance["evidence"],
        "operator": instance.get("operator", []),
    }


def unchecked(state: State, catalog: Catalog) -> list[str]:
    """Tasks of a frozen session whose party has not answered since the freeze began."""
    since = state.get("frozen_since")
    if since is None:
        return []
    queries = dict.fromkeys((Step.SUBMIT, Step.POLL, Step.CANCEL), "poll")
    queries |= dict.fromkeys((Step.COMPENSATE, Step.POLL_UNDO), "poll_undo")
    steps = ((i, step_of(i, catalog.tasks[i["type"]])) for i in state["instances"].values())
    return [
        i["id"]
        for i, step in steps
        if step in queries and catalog.tasks[i["type"]].supports_poll and i["checked"].get(queries[step], -1) < since
    ]


def summary(state: State, catalog: Catalog, now: int) -> dict[str, Any]:
    """Small, aggregable description of one session."""
    open_tasks = [i for i in state["instances"].values() if not i["retired"] and "completed" not in kinds(i)]
    return {
        "goal": state["goal"],
        "completed": state["completed"],
        "pending": sorted(i["type"] for i in open_tasks),
        "lifecycle": sum(1 for i in state["instances"].values() if i["retired"] and is_open(i, catalog)),
        "issues": sum(len(items) for items in issues_of(state, catalog).values()),
        "stuck": stuck(state, catalog, now),
        "eval_failed": state["eval_failed"],
        "frozen": state.get("frozen_since") is not None,
        "unchecked": unchecked(state, catalog),
        "operator": state.get("operator", []),
    }


def metrics(summaries: list[dict[str, Any]]) -> str:
    """Prometheus text exposition of many session summaries."""
    goals = Counter(s["goal"] or "none" for s in summaries)
    pending = Counter(name for s in summaries for name in s["pending"])
    lines = [f'sr_sessions{{goal="{g}"}} {n}' for g, n in sorted(goals.items())]
    lines += [f'sr_pending_tasks{{type="{name}"}} {n}' for name, n in sorted(pending.items())]
    lines += [
        f"sr_sessions_stuck {sum(1 for s in summaries if s['stuck'])}",
        f"sr_sessions_eval_failed {sum(1 for s in summaries if s['eval_failed'])}",
        f"sr_sessions_frozen {sum(1 for s in summaries if s['frozen'])}",
        f"sr_issue_items {sum(s['issues'] for s in summaries)}",
        f"sr_lifecycle_items {sum(s['lifecycle'] for s in summaries)}",
    ]
    return "\n".join(lines) + "\n"
