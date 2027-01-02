"""Measures one generated application as sessions: session checks, the build and dry runs.

usage: python run_sessions.py <app folder> <static|dry> [happy|faults|reject] [--relaxed]
Prints one JSON object per line as each figure becomes known, so a timeout still leaves figures.
"""

import importlib
import json
import os
import random
import sys
import time
from collections import Counter
from pathlib import Path

from run import RELAXED, load, out, timed

from regosaga.adapters.connectors.rego import engine as rego
from regosaga.adapters.connectors.rego.analyze import analyze
from temposaga.adapters.connectors.rules import RegoEngine as SessionEngine
from temposaga.app.evaluation.loop import SessionLoop
from temposaga.app.evaluation.processor import Processor, new_state
from temposaga.app.evaluation.views import issues_of
from temposaga.app.graph.lint import session_errors
from temposaga.tooling import manifest_of


def static(app: Path) -> None:
    info, root, catalog = load(app)
    connectors = importlib.import_module(f"{info['package']}.connectors").CONNECTORS
    rules = timed("analyze", lambda: analyze(root))
    problems = timed("lint_session", lambda: session_errors(rules, catalog, root, connectors))
    out(session_problems=len(problems), first_session=problems[:2])
    rego.write_manifest(root, timed("manifest", lambda: manifest_of(root, catalog)))


class Clocked:
    """Counts evaluations and their time."""

    def __init__(self, engine) -> None:
        self.engine, self.depends_on, self.calls, self.seconds = engine, engine.depends_on, 0, 0.0

    def evaluate(self, facts):
        start = time.perf_counter()
        try:
            return self.engine.evaluate(facts)
        finally:
            self.calls, self.seconds = self.calls + 1, self.seconds + time.perf_counter() - start


class Party:
    """Every desk at once. It remembers the effects outside, to check nothing is repeated or left behind."""

    def __init__(self, mode: str) -> None:
        self.mode, self.rng = mode, random.Random(7)
        self.sent: Counter = Counter()
        self.effects: dict[str, str] = {}
        self.rejected_one = False

    def answer(self, call) -> list[tuple[str, dict]]:
        """(op, outcome) pairs; the first answers the call, later ones arrive as extra events."""
        key, op = call["instance"], call["op"]
        if op == "submit":
            self.sent[key] += 1
            decision = "approved"
            if self.mode == "reject" and self.sent.total() > 1 and not self.rejected_one and ".review." in key:
                decision, self.rejected_one = "rejected", True
            done = {"status": "completed", "external_id": f"r-{key}"[:300], "output": {"decision": decision}}
            roll = self.rng.random() if self.mode == "faults" else 1
            if roll < 0.10:  # happened, answer lost
                self.effects[key] = "completed"
                return [(op, {"status": "unknown", "raised": True, "detail": "timeout"})]
            if roll < 0.15:
                return [(op, {"status": "refused", "detail": "no"})]
            self.effects[key] = "completed"
            return [(op, done), ("reply", done)] if roll < 0.20 else [(op, done)]
        if op in ("cancel", "compensate"):
            self.effects[key] = "undone"
            return [(op, {"status": "completed"})]
        undo = op == "poll_undo"
        known = self.effects.get(key)
        if known == ("undone" if undo else "completed"):
            done = {"status": "completed", "external_id": f"r-{key}"[:300]}
            return [(op, done if undo else {**done, "output": {"decision": "approved"}})]
        return [(op, {"status": "not_found"})]


def drive(processor, party, events, *, limit_s: float):
    """Run one session to rest in virtual time through the loop the workflow uses."""
    loop, now, started = SessionLoop({}), 1, time.perf_counter()
    figures = {"passes": 0, "max_pass_s": 0.0, "max_state_kb": 0, "max_batch": 0, "calls": 0, "rule_activity_failed": 0}
    queue, closed, rest = [], False, 0
    for event in events:
        loop.receive(dict(event))
    while time.perf_counter() - started < limit_s and figures["passes"] < 600:
        calls = loop.start_polls(now)
        if loop.ready(now):
            batch = loop.take()
            start = time.perf_counter()
            try:
                result = processor.process(loop.state or new_state("s1"), batch, now, busy=sorted(loop.running))
            except Exception as error:  # noqa: BLE001
                figures["rule_activity_failed"] += 1
                out(pass_error=f"{type(error).__name__}: {error}"[:200])
                break
            spent = time.perf_counter() - start
            figures["passes"] += 1
            figures["max_pass_s"] = round(max(figures["max_pass_s"], spent), 2)
            figures["max_batch"] = max(figures["max_batch"], len(batch))
            figures["max_state_kb"] = max(figures["max_state_kb"], len(json.dumps(result["state"])) // 1024)
            calls += loop.absorb(result, now)
            out(progress=figures["passes"], pass_s=round(spent, 2), commands=len(calls), events=len(batch),
                state_kb=len(json.dumps(result["state"])) // 1024,
                eval_failed=result["state"]["issues"].get("issue.engine.rules", {}).get("rule_eval_failed", [{}])[0].get("detail"))  # fmt: skip
            if result["state"]["eval_failed"]:
                rest += 1
                if rest > 2:
                    break
        for call in calls:
            figures["calls"] += 1
            answers = party.answer(call)
            queue.append((call, answers[0][1]))
            for op, extra in answers[1:]:
                loop.receive({"id": f"x{figures['calls']}", "kind": "outcome", "op": op,
                              "instance": call["instance"], **extra})  # fmt: skip
        if queue:
            for call, outcome in queue:
                loop.finish(call, outcome, now)
            queue = []
            now += 1
            continue
        if loop.ready(now):
            continue
        if not closed and not (loop.state or {}).get("sealed"):
            closed = True
            loop.receive({"id": "close", "kind": "input", "name": "input.case.closure", "value": {"reason": "done"}})
            continue
        due = loop.deadline()
        if due is None or due > 100_000 or loop.finished():
            break
        now = max(now + 1, due)
    figures["wall_s"] = round(time.perf_counter() - started, 1)
    figures["timed_out"] = time.perf_counter() - started >= limit_s
    return loop, now, figures


def dry(app: Path, mode: str) -> None:
    info, root, catalog = load(app)
    events = [{"id": f"e{n}", **e} for n, e in enumerate(json.loads((app / "events.json").read_text()))]
    limits = {} if info.get("limits") != "relaxed" else RELAXED
    if "--relaxed" in sys.argv:
        limits = RELAXED
    engine = Clocked(SessionEngine(root, processes=1, engine=os.environ.get("ENGINE", "regorus"), **limits))
    processor = Processor(catalog, engine)
    party = Party(mode)
    loop, now, figures = drive(processor, party, events, limit_s=float(info.get("limit_s", 420)))
    state = loop.state or new_state("s1")
    issues = issues_of(state, catalog)
    kinds = Counter(p["kind"] for items in issues.values() for item in items.values() for p in item["events"])
    out(
        mode=mode, **figures, evaluations=engine.calls, eval_total_s=round(engine.seconds, 1),
        instances=len(state["instances"]), goal=state["goal"], completed=state["completed"], issues=dict(kinds),
        repeated_requests=sum(c > 1 for c in party.sent.values()), requests=len(party.sent),
        effects_standing=sum(v == "completed" for v in party.effects.values()),
        effects_undone=sum(v == "undone" for v in party.effects.values()),
        cap_hit="state_size" in state["issues"].get("issue.engine.rules", {}),
        history_mb_estimate=round(figures["passes"] * 2 * figures["max_state_kb"] / 1024, 1),
    )  # fmt: skip
    if mode == "happy" and state["goal"] and not figures["timed_out"] and figures["wall_s"] < 60:
        shuffled = events[:]
        random.Random(3).shuffle(shuffled)
        other, _, _ = drive(processor, Party(mode), shuffled, limit_s=120)
        same = sorted(state["outputs"]) == sorted(other.state["outputs"]) and all(
            state["outputs"][k]["value"] == other.state["outputs"][k]["value"] for k in state["outputs"]
        )
        out(order_independent=same and state["goal"] == other.state["goal"])


if __name__ == "__main__":
    folder, phase = Path(sys.argv[1]).resolve(), sys.argv[2]
    if phase == "static":
        static(folder)
    else:
        dry(folder, sys.argv[3])
