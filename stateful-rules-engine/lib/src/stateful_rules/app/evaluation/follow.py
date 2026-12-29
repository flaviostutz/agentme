"""Simulates how a session goes on under a ruleset until it rests. Nothing is sent or changed.

A forecast, not a promise: every party is assumed to give the same kind of answer at once, no new
input arrives, and replies are the `sample_reply` of their task type.
"""

import json
from collections import Counter
from typing import Any

from stateful_rules.app.evaluation.loop import SessionLoop
from stateful_rules.app.evaluation.monitor import stuck
from stateful_rules.app.evaluation.processor import Processor
from stateful_rules.app.evaluation.views import State

MAX_PASSES = 300
_NAMES = {"request": "request", "cancel": "cancel", "compensate": "undo"}
_HOUR = 3600


def _answer(processor: Processor, call: dict[str, Any], *, accept: bool) -> dict[str, Any]:
    """What a party says that agrees to everything, or refuses everything."""
    op, task = call["op"], processor.catalog.tasks[call["type"]]
    if op in ("compensate", "status_undo"):
        return {"outcome": "applied" if accept else "refused"}
    if op == "cancel":
        return {"outcome": "not_applied" if accept else "refused"}
    if not accept:
        return {"outcome": "refused"}
    if task.reply_model is not None and task.sample_reply is None:
        return {"outcome": "accepted"}  # without a sample nobody knows what the rules would read
    return {"outcome": "applied", "data": task.sample_reply}


def follow(processor: Processor, state: State, now: int, *, accept: bool, hours: float = 24) -> dict[str, Any]:
    """Run one session forward for at most `hours`; count what it sends and tell how it ends."""
    start, end = now, now + int(hours * _HOUR)
    loop = SessionLoop({"state": json.loads(json.dumps(state))}, now)
    loop.receive({"kind": "check", "id": "follow"})
    actions: Counter[str] = Counter()
    unknown: set[str] = set()
    passes = 0
    while passes < MAX_PASSES:
        calls = loop.start_polls(now)
        if loop.ready(now):
            passes += 1
            running = sorted(loop.running)
            calls += loop.absorb(processor.process(loop.state or {}, loop.take(), now, busy=running), now)
        for call in calls:
            if call["op"] in _NAMES:
                actions[f"{_NAMES[call['op']]} {call['type']}"] += 1
            answer = _answer(processor, call, accept=accept)
            if answer["outcome"] == "accepted":
                unknown.add(call["type"])
            loop.finish(call, answer, now)
        deadline = loop.deadline()
        if loop.finished(now) or deadline is None or deadline > end:
            break
        now = max(now, deadline)
    last = loop.state or state
    issues, known = last["issues"].get("issue.engine", {}), state["issues"].get("issue.engine", {})
    problems = [name for name in issues if issues[name] and issues[name] != known.get(name)]
    if passes == MAX_PASSES:
        problems.append("never_rests")
    return {
        "actions": dict(sorted(actions.items())),
        "goal": last["goal"] if last["goal"] != state["goal"] else None,
        "problems": sorted(problems),
        "completed": last["completed"],
        "waiting": stuck(last, processor.catalog, start),
        "no_sample_reply": sorted(unknown),
    }


def outlook(followed: list[dict[str, Any]]) -> dict[str, Any]:
    """What `totals` does not add up: how many sessions finish, need a person or could not be followed."""
    return {
        "completed": sum(1 for f in followed if f["completed"]),
        "need_operator": sum(1 for f in followed if f["waiting"]),
        "no_sample_reply": sorted({name for f in followed for name in f["no_sample_reply"]}),
    }
