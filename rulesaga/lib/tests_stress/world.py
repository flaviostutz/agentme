"""A virtual-time world for dry runs: one session, faulty external parties and a clock.

It drives the same `SessionLoop` as the workflow, with parallel calls whose answers arrive late. Rules are
plain Python behind the rules port, so a scenario can use any rule shape.
"""

import heapq
import itertools
import json
from collections import defaultdict
from collections.abc import Callable
from typing import Any

from pydantic import BaseModel

from rulesaga.adapters.temporal.runtime import _recorded
from rulesaga.app.evaluation.compare import Listing, compare
from rulesaga.app.evaluation.loop import SessionLoop
from rulesaga.app.evaluation.monitor import facts_of, stuck
from rulesaga.app.evaluation.ports import Evaluation
from rulesaga.app.evaluation.processor import Processor, new_state
from rulesaga.app.evaluation.views import issues_of
from rulesaga.app.facts.catalog import Catalog, FactType, Goal, TaskType
from rulesaga.app.facts.naming import INGEST_ISSUES
from rulesaga.app.operations.labels import labels
from rulesaga.app.saga.contract import Effect, Status

MAX_TURNS = 50_000


class Receipt(BaseModel):
    """Reply of every simulated party."""

    receipt: str


class Order(BaseModel):
    status: str
    amount: int = 100
    lines: dict[str, int] = {}


class Rules:
    """Rules engine port over a Python function `facts -> (emits, tasks)`."""

    def __init__(self, function: Callable[[dict], tuple[list, list]]) -> None:
        self.function = function
        self.depends_on = {"task.app.charge": ["task.app.reserve"], "task.app.ship": ["task.app.charge"]}

    def evaluate(self, facts: dict[str, Any]) -> Evaluation:
        emits, tasks = self.function(facts)
        return Evaluation([{"rule": "r", **e} for e in emits], [{"rule": "r", **t} for t in tasks])


def items(facts: dict[str, Any], name: str) -> dict[str, Any]:
    """Items of a fact, empty when absent."""
    kind, aggregate, short = name.split(".")
    return facts[kind].get(aggregate, {}).get(short, {"value": {"items": {}}})["value"]["items"]


def shop(facts: dict[str, Any]) -> tuple[list, list]:
    """Reserve stock per line, charge once all is reserved, ship on request, finish on delivery."""
    order = facts["input"].get("order", {}).get("details", {}).get("value")
    if order is None:
        return [], []
    if order["status"] == "cancelled":
        return [{"name": "goal.app.cancelled"}], []
    amount, lines = order["amount"], order.get("lines") or {"l1": 1}
    tasks = [{"name": "task.app.reserve", "item": i, "params": {"qty": q}} for i, q in lines.items()]
    emits = [{"name": "timer.app.deadline", "item": "o", "value": {"seconds": 10_000, "start_key": str(amount)}}]
    if set(lines) <= set(items(facts, "reply.app.reserve")):
        tasks.append({"name": "task.app.charge", "item": "o", "params": {"amount": amount}})
    paid = "o" in items(facts, "reply.app.charge")
    if "ship" in facts["input"].get("app", {}) and paid:
        tasks.append(
            {"name": "task.app.ship", "item": "o", "params": {"to": facts["input"]["app"]["ship"]["value"]["to"]}}
        )
    if "delivery" in facts["input"].get("order", {}) and paid:
        emits.append({"name": "goal.app.completed"})
    elif items(facts, "timer.app.deadline").get("o", {}).get("fired_at") and not paid:
        emits.append({"name": "goal.app.expired"})
    return emits, tasks


def shop_catalog(**changes: dict[str, Any]) -> Catalog:
    """Catalog of the shop; `charge={...}` overrides fields of `task.app.charge`."""
    base: dict[str, dict[str, Any]] = {
        "reserve": {"key_facts": ()},
        "charge": {"key_facts": ("input.order.details.amount",)},
        "ship": {"effect": "irreversible", "on_change": "approval"},
    }
    common: dict[str, Any] = {"mode": "async", "reply_model": Receipt, "poll_every": 60, "late_window": 50}
    tasks = [TaskType(f"task.app.{n}", **(common | b | changes.get(n, {}))) for n, b in base.items()]
    facts = [FactType("input.order.details", Order), FactType("input.app.ship"), FactType("input.order.delivery")]
    facts += [FactType("timer.app.deadline"), FactType("derived.app.note")]
    return Catalog(
        facts,
        tasks,
        [
            Goal("goal.app.completed", keeps=tuple(f"task.app.{n}" for n in base)),
            Goal("goal.app.cancelled", priority=1),
            Goal("goal.app.expired", priority=2),
        ],
    )


INPUTS = {"order": "input.order.details", "delivery": "input.order.delivery"}


class World:
    """Runs one session and remembers every effect outside of it."""

    def __init__(self, rules: Any = None, catalog: Catalog | None = None, **options: Any) -> None:
        self.catalog = catalog or shop_catalog()
        self.processor = Processor(self.catalog, rules or Rules(shop), **options)
        self.loop, self.now = SessionLoop({}), 0
        self.queue: list = []
        self.ids = itertools.count(1)
        self.passes = 0
        self.effects: dict[str, dict] = {}  # key -> type, item, state
        self.undone: set[str] = set()
        self.undos: list[str] = []  # undos executed by a call, repeated ones included
        self.calls: list[tuple[int, str, str]] = []
        self.violations: list[str] = []
        self.asked: set[str] = set()  # undo requests that arrived
        self.plans: dict[tuple[str, str], list] = defaultdict(list)
        self.latency: Any = 0  # seconds each external call takes, or a function of the call
        self.calling: set[str] = set()
        self.frozen = False
        self.once = False  # the party is not idempotent: a second request is a violation
        self.log: list[dict] = []  # events from outside, as delivered
        self.pass_latency = 0  # seconds a pass takes; events arrive meanwhile
        self.data: Any = "valid"
        self.always: dict[tuple[str, str], str] = {}  # answer once the plan is used up
        self.lied = False  # the party answered something else than what happened
        self.stops: dict[str, int] = {}  # `<task>:<op>` -> number of the stop, as workers see it

    # script

    def plan(self, domain: str, op: str, *answers: str) -> "World":
        """Answers of the next calls; afterwards the party behaves."""
        self.plans[(domain, op)] += answers
        return self

    def at(self, time: int, *actions: Any) -> "World":
        """Schedule events (dicts) or callables."""
        for action in actions:
            heapq.heappush(self.queue, (time, next(self.ids), action))
        return self

    def order(self, time: int, status: str = "open", amount: int = 100, **extra: Any) -> "World":
        return self.input(time, "order", {"status": status, "amount": amount, **extra})

    def input(self, time: int, name: str, value: Any, **extra: Any) -> "World":
        return self.at(time, {"kind": "input", "name": INPUTS.get(name, f"input.app.{name}"), "value": value, **extra})

    def pause(self, time: int) -> "World":
        return self.at(time, {"kind": "pause", "actor": "ops"})

    def resume(self, time: int) -> "World":
        return self.at(time, {"kind": "resume", "actor": "ops"})

    def stop(self, time: int, domain: str, *ops: str) -> "World":
        """Stop the calls of one task, as the control workflow would."""

        def act() -> None:
            for op in ops or ("submit", "cancel", "compensate", "poll"):
                self.stops[f"task.app.{domain}:{op}"] = next(self.ids)

        return self.at(time, act)

    def lift(self, time: int, domain: str = "") -> "World":
        """Drop the stops; the session is told, or finds out at its next look."""

        def act() -> None:
            for key in [k for k in self.stops if k.startswith(f"task.app.{domain}")]:
                del self.stops[key]

        return self.at(time, act)

    def release(self, time: int) -> "World":
        """The control workflow lets this session pass the stops that are still on."""

        def act() -> None:
            for key, epoch in self.stops.items():
                self.loop.receive({"id": f"release:{key}:{epoch}", "kind": "release_stop", "stop": key, "epoch": epoch})

        return self.at(time, act)

    def operator(self, time: int, kind: str, domain: str = "", gen: int = 1, key: str = "") -> "World":
        def act() -> dict:
            return {
                "kind": kind,
                "actor": "ops",
                "instance": key or (self.instance(domain, gen)["id"] if domain else ""),
            }

        return self.at(time, act)

    def webhook(
        self, time: int, domain: str, outcome: str, *, gen: int = 1, undo: bool = False, **extra: Any
    ) -> "World":
        """The party reports; `applied` also makes the effect real."""

        def act() -> dict:
            key = self.instance(domain, gen)["id"]
            if outcome == "completed" and key in self.effects and not undo:
                self.effects[key]["state"] = "completed"
            if undo and outcome == "completed":
                self.undone.add(key)
            event = {"kind": "outcome", "op": "reply", "instance": key + (".undo" if undo else ""), "status": outcome}
            return {**event, "external_id": key, "output": {"receipt": key}, **extra}

        return self.at(time, act)

    def fails(self, time: int, domain: str, outcome: str = "no_effect", *, gen: int = 1, **extra: Any) -> "World":
        """The effect is taken back, and the party reports it."""

        def act() -> None:
            self.effects[self.instance(domain, gen)["id"]]["state"] = "cancelled"

        return self.at(time, act).webhook(time, domain, outcome, gen=gen, **extra)

    def pay(self, time: int, domain: str = "charge", gen: int = 1) -> "World":
        """The effect happens silently: only a status query can tell."""

        def act() -> None:
            self.effects[self.instance(domain, gen)["id"]]["state"] = "completed"

        return self.at(time, act)

    def instance(self, domain: str, gen: int = 1, item: str | None = None) -> dict:
        return next(
            i
            for i in self.state["instances"].values()
            if i["type"] == f"task.app.{domain}" and i["gen"] == gen and item in (None, i["item"])
        )

    # external parties

    def _perform(self, command: dict) -> dict:
        domain, op, key = command["type"].split(".")[2], command["op"], command["instance"]
        self.calls.append((self.now, op, key))
        planned = self.plans[(domain, op)].pop(0) if self.plans[(domain, op)] else self.always.get((domain, op), "ok")
        answer, _, detail = planned.partition(": ")
        told = {"detail": detail} if detail else {}
        if answer == "lost":
            return {"status": "unknown"}  # never reached the party
        if answer.startswith("says "):  # the answer is not what happened: nothing did
            self.lied = True
            return {"status": answer.removeprefix("says "), "external_id": key, "output": {"receipt": key}, **told}
        effect = self.effects.get(key)
        if answer.startswith("does, says "):
            self.lied = True
            getattr(self, f"_{op}")(command, effect, "ok")
            return {
                "status": answer.removeprefix("does, says "),
                "external_id": key,
                "output": {"receipt": key},
                **told,
            }
        result = getattr(self, f"_{op}")(command, effect, answer)
        return {"status": "unknown"} if answer == "timeout" else {"external_id": key, **result, **told}

    def _applied(self, key: str) -> dict:
        data = {"receipt": key} if self.data == "valid" else self.data
        return {"status": "completed", "output": data}

    def _invoke(self, command: dict, effect: dict | None, answer: str) -> dict:
        key = command["instance"]
        if answer in ("refused", "no_effect"):
            return {"status": answer}
        if effect is not None and self.once:
            self.violations.append(f"{key} sent twice")
        if effect is None:
            twins = [
                k
                for k, e in self.effects.items()
                if (e["type"], e["item"]) == (command["type"], self._item(key)) and self._stands(k)
            ]
            if twins and not self.lied and self.catalog.tasks[command["type"]].effect == "mutating":
                self.violations.append(f"{key} sent while {twins} stands")
            state = "pending" if answer == "pending" else "completed"
            self.effects[key] = {"type": command["type"], "item": self._item(key), "state": state}
        return {"status": "pending"} if self.effects[key]["state"] == "pending" else self._applied(key)

    def _item(self, key: str) -> str:
        return key.split(".")[-2]

    def _status(self, command: dict, effect: dict | None, answer: str) -> dict:
        if effect is None:
            return {"status": "not_found"}
        states = {"pending": {"status": "pending"}, "cancelled": {"status": "no_effect"}}
        return states.get(effect["state"]) or self._applied(command["instance"])

    def _cancel(self, command: dict, effect: dict | None, answer: str) -> dict:
        if effect is None:
            return {"status": "not_found"}
        if effect["state"] == "completed":
            return self._applied(command["instance"])
        if answer in ("refused", "pending"):
            return {"status": answer}
        effect["state"] = "cancelled"
        return {"status": "no_effect"}

    def _compensate(self, command: dict, effect: dict | None, answer: str) -> dict:
        key = command["instance"]
        if (effect is None or effect["state"] != "completed") and not self.lied:
            self.violations.append(f"{key} undone without an effect")
        if answer == "refused":
            return {"status": "refused"}
        self.asked.add(key)
        if answer != "pending":
            self.undone.add(key)
            self.undos.append(key)
        return {"status": "pending"} if answer == "pending" else {"status": "completed"}

    def _status_undo(self, command: dict, effect: dict | None, answer: str) -> dict:
        if command["instance"] in self.undone:
            return {"status": "completed"}
        return {"status": "pending" if command["instance"] in self.asked else "not_found"}

    # loop

    def _arrivals(self) -> None:
        while self.queue and self.queue[0][0] <= self.now:
            _, number, action = heapq.heappop(self.queue)
            event = action() if callable(action) else action
            if event is not None:
                self.log.append({"id": f"x{number}", **event})
                self.loop.receive(self.log[-1])

    def _call(self, calls: list[dict]) -> None:
        """The party acts now; its answer takes `latency` seconds and may be outdated on arrival."""
        for call in calls:
            stop = f"{call['type']}:{'poll' if call['op'].startswith('poll') else call['op']}"
            stopped = stop in self.stops and self.state["released"].get(stop) != self.stops[stop]
            if stopped and call["op"].startswith("poll"):
                self.loop.finish(call, {"status": "held"}, self.now)  # the activity refuses to ask
                continue
            if call["instance"] in self.calling:
                self.violations.append(f"two calls at once for {call['instance']}")
            self.calling.add(call["instance"])
            outcome = self._perform(call)
            self.at(
                self.now + (self.latency(call) if callable(self.latency) else self.latency), self._answer(call, outcome)
            )

    def _answer(self, call: dict, outcome: dict) -> Callable[[], None]:
        def act() -> None:
            self.calling.discard(call["instance"])
            self.loop.finish(call, outcome, self.now)

        return act

    def _pass(self) -> None:
        self.passes += 1
        busy = sorted(self.loop.running)
        given = json.loads(json.dumps(self.loop.state or new_state("s")))
        stops = dict(self.stops)
        result = self.processor.process(given, self.loop.take(), self.now, busy=busy, frozen=self.frozen, stops=stops)
        self._check_pass(given, result, stops)
        self.now += self.pass_latency
        self._arrivals()
        self._call(self.loop.absorb(json.loads(json.dumps(result)), self.now))

    def _check_pass(self, before: dict, result: dict, stops: dict) -> None:
        """What must hold after every single pass."""
        after = result["state"]
        sent = [c for c in result["commands"] if c["op"] in ("submit", "cancel", "compensate")]
        for command in sent:
            stop = f"{command['type']}:{command['op']}"
            if stop in stops and after["released"].get(stop) != stops[stop]:
                self.violations.append(f"{stop} sent for {command['instance']} while stopped")
        if after["paused"] and sent:
            self.violations.append(f"sent while paused: {sent}")
        self._check_timers(before, after)
        waits = bool(after["paused"] or after["blocked"])
        if waits != bool(after["wait_since"]):
            self.violations.append(f"timers {'run' if waits else 'stand'} although the session {after['blocked']}")
        found_labels = labels(after, self.catalog, self.now)
        if ("status:paused" in found_labels) != bool(after["paused"]):
            self.violations.append(f"labels disagree with the pause: {found_labels}")
        if ("status:held" in found_labels) != bool(after["blocked"]):
            self.violations.append(f"labels disagree with the stops: {found_labels}")

    def _check_timers(self, before: dict, after: dict) -> None:
        """A timer due while standing still must not fire before the session goes on."""
        since = before.get("wait_since")
        if since is None or after["wait_since"] is None:
            return
        for name, found in after["timers"].items():
            for item, timer in found.items():
                old = before["timers"].get(name, {}).get(item, {})
                newly = timer["fired_at"] is not None and old.get("fired_at") is None
                if newly and timer["started_at"] + timer["seconds"] > since:
                    self.violations.append(f"{name} {item} fired while timers stand still")

    def run(self, until: int = 200_000) -> "World":
        """Run until the session completes or nothing more happens before `until`."""
        for _ in range(MAX_TURNS):
            self._arrivals()
            self._call(self.loop.start_polls(self.now))
            if self.loop.ready(self.now):
                self._pass()
            elif self.loop.finished():
                return self
            else:
                times = [q[0] for q in self.queue[:1]]
                deadline = self.loop.deadline()
                times += [deadline] if deadline is not None else []
                if not times or min(times) > until:
                    self.now = until
                    return self
                self.now = max(self.now, min(times))
        msg = "the session never rests"
        raise AssertionError(msg)

    def late(self) -> dict[str, Any]:
        """Deliver what is still queued to the completed session, as `Sessions.send` does.

        It is not opened again: what it did not record goes to its late session, whose state is returned.
        """
        assert self.loop.finished()
        events = []
        while self.queue:
            _, number, action = heapq.heappop(self.queue)
            if event := action() if callable(action) else action:
                events.append({"id": f"late{number}", **event})
        kept = {**new_state(self.state["session_id"]), "sealed": True}
        unknown = [event for event in events if not _recorded(self.state, event)]
        return self.processor.process(kept, unknown, self.now)["state"] if unknown else kept

    def restore(self, backup: dict, events: int) -> "World":
        """Go back to an older state with frozen workers; sources deliver later events again."""
        self.loop = SessionLoop(json.loads(json.dumps(backup)))
        self.queue, self.calling, self.frozen = [], set(), True
        self.at(self.now, {"kind": "check", "id": f"check{self.now}"})
        for event in self.log[events:]:
            self.at(self.now, dict(event))
        return self

    def compare(self, since: int = -10_000) -> "World":
        """Deliver what the party's own list shows and the session does not know."""
        effects = []
        for key, effect in self.effects.items():
            result = {"pending": Status.PENDING, "completed": Status.COMPLETED}.get(effect["state"], Status.NO_EFFECT)
            undone = key in self.undone
            data = {"receipt": key} if result is Status.COMPLETED else None
            effects.append(Effect(key, Status.NO_EFFECT if undone else result, key, data, undone=undone))
        listing = Listing(frozenset(self.catalog.tasks), since, self.now)
        return self.at(self.now, *compare(self.state, effects, self.catalog, listing))

    @property
    def state(self) -> dict[str, Any]:
        return self.loop.state or new_state("s")

    # results

    def _stands(self, key: str) -> bool:
        return self.effects[key]["state"] != "cancelled" and key not in self.undone

    def standing(self, domain: str) -> list[str]:
        """Effects that exist outside and were not undone."""
        return sorted(k for k, e in self.effects.items() if e["type"] == f"task.app.{domain}" and self._stands(k))

    def ops(self, domain: str) -> list[str]:
        """Calls made to one party, without status queries."""
        return [op for _, op, key in self.calls if f".{domain}." in key and not op.startswith("poll")]

    @property
    def issues(self) -> dict[str, Any]:
        return issues_of(self.state, self.catalog)

    @property
    def facts(self) -> dict[str, Any]:
        return facts_of(self.state, self.catalog)

    @property
    def stuck(self) -> list[str]:
        return stuck(self.state, self.catalog, self.now)

    def check(self) -> None:
        """Invariants of every dry run."""
        assert not self.violations, self.violations
        live = {i["id"] for i in self.state["instances"].values() if not i["retired"]}
        for key in self.effects:
            kept = self.catalog.tasks[self.effects[key]["type"]].effect != "mutating"
            settled = any(e["kind"] == "settled" for e in self.state["instances"][key]["evidence"])
            if self.lied:
                continue  # judged by the scenario
            if self.state["completed"] and self._stands(key) and key not in live and not kept and not settled:
                resolved = self.state["instances"][key].get("resolved")
                assert resolved, f"completed but {key} stands"
        if not self.state["completed"]:
            assert self.stuck, "neither completed nor reported"


def held(state: dict[str, Any]) -> list[str]:
    """Instances that a late session holds an issue about."""
    return sorted(state["issues"].get(INGEST_ISSUES, {}))
