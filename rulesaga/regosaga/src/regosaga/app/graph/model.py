"""Engine-neutral description of what rules read and write."""

from dataclasses import dataclass, field, replace
from typing import NamedTuple


class Read(NamedTuple):
    """A fact read by a rule."""

    fact: str
    negated: bool = False


class Access(NamedTuple):
    """An attribute path that a rule reads, as `fact_path` writes it; `None` stands for any key."""

    path: tuple[str | None, ...]
    literal: tuple[str, object] | None = None  # (type, value) it is compared with


class Condition(NamedTuple):
    """Something that must hold on a path for a rule to produce anything."""

    path: tuple[str | None, ...]
    op: str  # present, absent, eq, neq, gt, gte, lt or lte
    value: tuple[str, object] | None = None  # (type, value) of the literal compared with


@dataclass
class Rule:
    """One rule. `kind` is `emit`, `task` or `helper`; calls ending in `!` are negated."""

    package: str
    kind: str
    name: str
    writes: str | None = None
    rule_id: str | None = None
    reads: list[Read] = field(default_factory=list)
    calls: list[str] = field(default_factory=list)
    builtins: list[str] = field(default_factory=list)
    dynamic: bool = False
    file: str = ""  # relative to the rules folder
    doc: dict[str, object] = field(default_factory=dict)
    logic: str = ""  # fingerprint of what the rule does, without comments
    accesses: list[Access] = field(default_factory=list)
    written: dict[str, object] = field(default_factory=dict)  # object keys of `params` and `value` and their sources
    keys: tuple[str, ...] = ()  # keys of the output object itself
    requires: list[Condition] = field(default_factory=list)  # all of them hold when the rule fires
    gives: str | None = None  # canonical `value` or `params`; None when it cannot be told
    at: str = ""  # `<file>:<line>` of the rule, for messages
    title_placed: bool = True  # whether `title` is on the line before `description`
    bad_paths: list[str] = field(default_factory=list)  # what is wrong with the paths it reads

    @property
    def where(self) -> str:
        """How messages name the rule: `<file>:<line>: <rule id>`, the id as in its `"rule"` output."""
        name = self.rule_id or self.name
        return f"{self.at}: {name}" if self.at else f"{self.package}:{name}"


@dataclass
class SourceFile:
    """One rules file."""

    path: str
    package: str
    description: str
    words: int


def expand(rules: list[Rule]) -> list[Rule]:
    """Give every output rule the reads of the helper rules it uses."""
    helpers: dict[tuple[str, str], list[Rule]] = {}
    for rule in rules:
        if rule.kind == "helper":
            helpers.setdefault((rule.package, rule.name), []).append(rule)

    def reads_of(rule: Rule, seen: frozenset[str]) -> list[Read]:
        found = list(rule.reads)
        for call in rule.calls:
            name, negated = call.rstrip("!"), call.endswith("!")
            if name in seen:
                continue
            for helper in helpers.get((rule.package, name), []):
                found += [Read(r.fact, r.negated or negated) for r in reads_of(helper, seen | {name})]
        return found

    return [replace(rule, reads=reads_of(rule, frozenset())) for rule in rules if rule.kind != "helper"]
