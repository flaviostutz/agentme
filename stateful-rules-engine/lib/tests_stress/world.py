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

from stateful_rules.app.evaluation.compare import Listing, compare
from stateful_rules.app.evaluation.loop import SessionLoop
from stateful_rules.app.evaluation.monitor import facts_of, stuck
from stateful_rules.app.evaluation.ports import Evaluation
from stateful_rules.app.evaluation.processor import Processor, new_state
from stateful_rules.app.evaluation.views import issues_of
from stateful_rules.app.facts.catalog import Catalog, FactType, Goal, TaskType
from stateful_rules.app.saga.contract import Effect, Result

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

    def __init__(self, function: Callable[[dict], tuple[list, list]], version: int = 1, digest: str = "a") -> None:
        self.function, self.version, self.digest = function, version, digest

    def evaluate(self, facts: dict[str, Any]) -> Evaluation:
        emits, tasks = self.function(facts)
        return Evaluation([{"rule": "r", **e} for e in emits], [{"rule": "r", **t} for t in tasks])


def items(facts: dict[str, Any], name: str) -> dict[str, Any]:
    """Items of a fact, empty when absent."""
    kind, domain = name.split(".")
    return facts[kind].get(domain, {"value": {"items": {}}})["value"]["items"]


def shop(facts: dict[str, Any]) -> tuple[list, list]:
    """Reserve stock per line, charge once all is reserved, ship on request, finish on delivery."""
    order = facts["input"].get("order", {}).get("value")
    if order is None:
        return [], []
    if order["status"] == "cancelled":
        return [{"name": "goal.cancelled"}], []
    amount, lines = order["amount"], order.get("lines") or {"l1": 1}
    tasks = [{"name": "task.reserve", "item": i, "params": {"qty": q}} for i, q in lines.items()]
    emits = [{"name": "timer.deadline", "item": "o", "value": {"seconds": 10_000, "start_key": str(amount)}}]
    if set(lines) <= set(items(facts, "reply.reserve")):
        tasks.append({"name": "task.charge", "item": "o", "params": {"amount": amount}})
    paid = "o" in items(facts, "reply.charge")
    if "ship" in facts["input"] and paid:
        tasks.append({"name": "task.ship", "item": "o", "params": {"to": facts["input"]["ship"]["value"]["to"]}})
    if "delivery" in facts["input"] and paid:
        emits.append({"name": "goal.completed"})
    elif items(facts, "timer.deadline").get("o", {}).get("fired_at") and not paid:
        emits.append({"name": "goal.expired"})
    return emits, tasks


def shop_catalog(**changes: dict[str, Any]) -> Catalog:
    """Catalog of the shop; `charge={...}` overrides fields of `task.charge`."""
    base: dict[str, dict[str, Any]] = {
        "reserve": {"key_facts": ()},
        "charge": {"key_facts": ("input.order.amount",), "depends_on": ("task.reserve",)},
        "ship": {"effect": "irreversible", "on_change": "approval", "depends_on": ("task.charge",)},
    }
    common: dict[str, Any] = {"reply_model": Receipt, "poll_every": 60, "late_window": 50}
    tasks = [TaskType(f"task.{n}", **(common | b | changes.get(n, {}))) for n, b in base.items()]
    facts = [FactType("input.order", Order), FactType("input.ship"), FactType("input.delivery")]
    facts += [FactType("timer.deadline"), FactType("derived.note")]
    return Catalog(
        facts,
        tasks,
        [
            Goal("goal.completed", keeps=tuple(f"task.{n}" for n in base)),
            Goal("goal.cancelled", priority=1),
            Goal("goal.expired", priority=2),
        ],
    )


class World:
    """Runs one session and remembers every effect outside of it."""

    def __init__(self, rules: Any = None, catalog: Catalog | None = None, **options: Any) -> None:
        self.catalog = catalog or shop_catalog()
        self.processor = Processor(self.catalog, rules or Rules(shop), **options)
        self.loop, self.now = SessionLoop({}, 0), 0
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
        return self.at(time, {"kind": "input", "name": f"input.{name}", "value": value, **extra})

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
            if outcome == "applied" and key in self.effects and not undo:
                self.effects[key]["state"] = "applied"
            if undo and outcome == "applied":
                self.undone.add(key)
            event = {"kind": "outcome", "op": "reply", "instance": key + (".undo" if undo else ""), "outcome": outcome}
            return {**event, "ref": key, "data": {"receipt": key}, **extra}

        return self.at(time, act)

    def fails(self, time: int, domain: str, outcome: str = "not_applied", *, gen: int = 1, **extra: Any) -> "World":
        """The effect is taken back, and the party reports it."""

        def act() -> None:
            self.effects[self.instance(domain, gen)["id"]]["state"] = "cancelled"

        return self.at(time, act).webhook(time, domain, outcome, gen=gen, **extra)

    def pay(self, time: int, domain: str = "charge", gen: int = 1) -> "World":
        """The effect happens silently: only a status query can tell."""

        def act() -> None:
            self.effects[self.instance(domain, gen)["id"]]["state"] = "applied"

        return self.at(time, act)

    def instance(self, domain: str, gen: int = 1, item: str | None = None) -> dict:
        return next(
            i
            for i in self.state["instances"].values()
            if i["type"] == f"task.{domain}" and i["gen"] == gen and item in (None, i["item"])
        )

    # external parties

    def _perform(self, command: dict) -> dict:
        domain, op, key = command["type"].split(".")[1], command["op"], command["instance"]
        self.calls.append((self.now, op, key))
        planned = self.plans[(domain, op)].pop(0) if self.plans[(domain, op)] else self.always.get((domain, op), "ok")
        answer, _, detail = planned.partition(": ")
        told = {"detail": detail} if detail else {}
        if answer == "lost":
            return {"outcome": "unknown"}  # never reached the party
        if answer.startswith("says "):  # the answer is not what happened: nothing did
            self.lied = True
            return {"outcome": answer.removeprefix("says "), "ref": key, "data": {"receipt": key}, **told}
        effect = self.effects.get(key)
        if answer.startswith("does, says "):
            self.lied = True
            getattr(self, f"_{op}")(command, effect, "ok")
            return {"outcome": answer.removeprefix("does, says "), "ref": key, "data": {"receipt": key}, **told}
        result = getattr(self, f"_{op}")(command, effect, answer)
        return {"outcome": "unknown"} if answer == "timeout" else {"ref": key, **result, **told}

    def _applied(self, key: str) -> dict:
        data = {"receipt": key} if self.data == "valid" else self.data
        return {"outcome": "applied", "data": data}

    def _request(self, command: dict, effect: dict | None, answer: str) -> dict:
        key = command["instance"]
        if answer in ("refused", "not_applied"):
            return {"outcome": answer}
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
            state = "pending" if answer == "accepted" else "applied"
            self.effects[key] = {"type": command["type"], "item": self._item(key), "state": state}
        return {"outcome": "accepted"} if self.effects[key]["state"] == "pending" else self._applied(key)

    def _item(self, key: str) -> str:
        return key.split(".")[-2]

    def _status(self, command: dict, effect: dict | None, answer: str) -> dict:
        if effect is None:
            return {"outcome": "not_found"}
        states = {"pending": {"outcome": "accepted"}, "cancelled": {"outcome": "not_applied"}}
        return states.get(effect["state"]) or self._applied(command["instance"])

    def _cancel(self, command: dict, effect: dict | None, answer: str) -> dict:
        if effect is None:
            return {"outcome": "not_found"}
        if effect["state"] == "applied":
            return self._applied(command["instance"])
        if answer in ("refused", "accepted"):
            return {"outcome": answer}
        effect["state"] = "cancelled"
        return {"outcome": "not_applied"}

    def _compensate(self, command: dict, effect: dict | None, answer: str) -> dict:
        key = command["instance"]
        if (effect is None or effect["state"] != "applied") and not self.lied:
            self.violations.append(f"{key} undone without an effect")
        if answer == "refused":
            return {"outcome": "refused"}
        self.asked.add(key)
        if answer != "accepted":
            self.undone.add(key)
            self.undos.append(key)
        return {"outcome": "accepted"} if answer == "accepted" else {"outcome": "applied"}

    def _status_undo(self, command: dict, effect: dict | None, answer: str) -> dict:
        if command["instance"] in self.undone:
            return {"outcome": "applied"}
        return {"outcome": "accepted" if command["instance"] in self.asked else "not_found"}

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
        result = self.processor.process(given, self.loop.take(), self.now, busy=busy, frozen=self.frozen)
        self.now += self.pass_latency
        self._arrivals()
        self._call(self.loop.absorb(json.loads(json.dumps(result)), self.now))

    def run(self, until: int = 200_000) -> "World":
        """Run until the session completes or nothing more happens before `until`."""
        for _ in range(MAX_TURNS):
            self._arrivals()
            self._call(self.loop.start_polls(self.now))
            if self.loop.ready(self.now):
                self._pass()
            elif self.loop.finished(self.now):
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

    def reopen(self) -> "World":
        """A late event starts a completed session again from what it returned."""
        assert self.loop.finished(self.now)
        self.loop = SessionLoop({**json.loads(json.dumps(self.loop.carried())), "linger": 60}, self.now)
        return self

    def restore(self, backup: dict, events: int) -> "World":
        """Go back to an older state with frozen workers; sources deliver later events again."""
        self.loop = SessionLoop(json.loads(json.dumps(backup)), self.now)
        self.queue, self.calling, self.frozen = [], set(), True
        self.at(self.now, {"kind": "check", "id": f"check{self.now}"})
        for event in self.log[events:]:
            self.at(self.now, dict(event))
        return self

    def compare(self, since: int = -10_000) -> "World":
        """Deliver what the party's own list shows and the session does not know."""
        effects = []
        for key, effect in self.effects.items():
            result = {"pending": Result.ACCEPTED, "applied": Result.APPLIED}.get(effect["state"], Result.NOT_APPLIED)
            undone = key in self.undone
            data = {"receipt": key} if result is Result.APPLIED else None
            effects.append(Effect(key, Result.NOT_APPLIED if undone else result, key, data, undone=undone))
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
        return sorted(k for k, e in self.effects.items() if e["type"] == f"task.{domain}" and self._stands(k))

    def ops(self, domain: str) -> list[str]:
        """Calls made to one party, without status queries."""
        return [op for _, op, key in self.calls if f".{domain}." in key and not op.startswith("status")]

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
