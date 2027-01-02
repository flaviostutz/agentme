"""Every engine must agree with OPA, and only the chosen one runs."""

import json
import shutil
import subprocess
import time

import pytest

from regosaga import (
    DEADLINE,
    ENGINES,
    Aggregate,
    Catalog,
    EngineBusyError,
    EvaluationError,
    FactType,
    InvalidFactError,
    OpaReference,
    RegoEngine,
    analyze,
    build,
    compat,
    load_errors,
    rule_files,
    scenario_errors,
)
from regosaga.adapters.connectors.rego import engine
from regosaga.adapters.connectors.rego.analyze import type_errors
from support import CATALOG, RULES, RULESET, order, record, reply, with_input


def facts_samples():
    large = with_input({}, "order.details", order(90_000))
    yield RULESET.eval(large, 0).facts
    approved = reply(large, "approval.review", {"decision": "approved", "approver": "boss"})
    yield RULESET.eval(approved, 10).facts
    paid = reply(record(approved, "payment.charge", "completed"), "payment.charge", {"payment_id": "p1"})
    yield RULESET.eval(with_input(paid, "order.delivery", {"order_id": "o1"}), 20).facts
    yield RULESET.eval(with_input({}, "order.details", order()), 5000).facts


def canonical(evaluation):
    return [sorted(json.dumps(o, sort_keys=True) for o in part) for part in evaluation]


@pytest.mark.parametrize("name", ENGINES)
def test_every_engine_matches_opa(tmp_path, name):
    rules = RegoEngine(RULES, processes=1, verify=False, data=RULESET.engine.given, engine=name)
    for facts in facts_samples():
        source = tmp_path / "input.json"
        source.write_text(json.dumps(facts))
        loaded = tmp_path / "data.json"
        loaded.write_text(rules.data)
        command = [shutil.which("opa") or "", "eval", "-f", "json", "-i", str(source)]
        done = subprocess.run(
            [*command, *[a for f in rule_files(RULES) for a in ("-d", str(f))], "-d", str(loaded), "data.rules"],
            capture_output=True,
            check=True,
        )
        tree = json.loads(done.stdout)["result"][0]["expressions"][0]["value"]
        assert canonical(engine.collect(tree, RULESET.engine.packages)) == canonical(rules.evaluate(facts))


@pytest.mark.parametrize(
    "body",
    [
        'x := 1 if true\nx := 2 if true\nemit contains {"name": "derived.app.a", "rule": "r", "value": x} if true\n',
        'emit contains {"name": "derived.app.a", "rule": "r", "value": 1 / 0} if true\n',
        'emit contains {"name": "derived.app.a", "rule": "r"} if nope.nothing(1)\n',
        'emit contains {"value": 1} if true\n',
    ],
)
@pytest.mark.parametrize("name", ENGINES)
def test_broken_rules_raise_instead_of_returning_nothing(tmp_path, body, name):
    (tmp_path / "a.rego").write_text("package rules.a\nimport rego.v1\n" + body)
    with pytest.raises(EvaluationError):
        RegoEngine(tmp_path, verify=False, engine=name).evaluate({})


@pytest.mark.parametrize(
    ("condition", "text"),
    [
        ('text == "José"', "José"),
        ('text == "東京"', "東京"),
        ("count(text) == 4", "José"),
        ("count(text) == 1", "😀"),
        ('text == "a\\nb \\"q\\" c\\\\d"', 'a\nb "q" c\\d'),
        ("count(text) > 0", "half a pair \ud800"),
    ],
)
@pytest.mark.parametrize("name", ENGINES)
def test_rules_read_text_of_any_language_as_it_is(tmp_path, condition, text, name):
    if name == "regorus" and text == "😀":
        pytest.xfail("regorus counts an emoji as 2 characters")
    source = "package rules.a\nimport rego.v1\ntext := input.text\n"
    source += f'emit contains {{"name": "derived.app.a", "rule": "r", "value": text}} if {condition}\n'
    (tmp_path / "a.rego").write_text(source)
    (emit,) = RegoEngine(tmp_path, processes=1, verify=False, engine=name).evaluate({"text": text}).emits
    assert emit["value"] == text.encode("utf-8", "replace").decode()


def lookup(tmp_path, value: str) -> None:
    rule = f'package rules.a\nimport rego.v1\nemit contains {{"name": "derived.app.a", "rule": "r", "value": {value}}}'
    (tmp_path / "a.rego").write_text(f"{rule} if true\n")


def values(rules: RegoEngine, facts: dict) -> list:
    return [emit["value"] for emit in rules.evaluate(facts).emits]


def test_regorus_is_the_default_and_an_unknown_engine_is_refused(tmp_path):
    lookup(tmp_path, "1")
    assert RegoEngine(tmp_path, verify=False).engine_name == "regorus"
    with pytest.raises(EvaluationError, match="unknown rules engine"):
        RegoEngine(tmp_path, verify=False, engine="wasm")


@pytest.mark.parametrize("name", ENGINES)
def test_second_evaluation_sees_nothing_of_the_first(tmp_path, name):
    lookup(tmp_path, 'object.get(input, "n", 0)')
    rules = RegoEngine(tmp_path, processes=1, verify=False, engine=name)
    assert [values(rules, {"n": 7}), values(rules, {})] == [[7], [0]]


@pytest.mark.parametrize("name", ENGINES)
def test_failing_rule_stays_an_error_that_quotes_no_fact(tmp_path, name):
    lookup(tmp_path, "to_number(input.secret)")
    rules = RegoEngine(tmp_path, processes=1, verify=False, engine=name)
    with pytest.raises(EvaluationError) as error:
        rules.evaluate({"secret": "hidden-value"})
    assert "hidden-value" not in str(error.value)


def test_what_the_chosen_engine_cannot_do_is_not_given_to_another(tmp_path, monkeypatch):
    lookup(tmp_path, "input.n")
    other = []
    monkeypatch.setattr(engine, "opa_tree", lambda *args: other.append(args))
    rules = RegoEngine(tmp_path, processes=1, verify=False, timeout=0)
    with pytest.raises(EvaluationError, match="needed more than"):
        rules.evaluate({"n": 1})
    assert other == []


def test_opa_runs_no_child_process(tmp_path, monkeypatch):
    lookup(tmp_path, "input.n")
    monkeypatch.setattr(engine, "_Child", None)
    assert values(RegoEngine(tmp_path, processes=1, verify=False, engine="opa"), {"n": 3}) == [3]


def test_rules_longer_than_regorus_allows_by_default_load(tmp_path):
    long = "".join(f"x{n} := {n}\n" for n in range(20_001))
    (tmp_path / "a.rego").write_text(f"package rules.a\nimport rego.v1\n{long}")
    assert RegoEngine(tmp_path, processes=1, verify=False, timeout=60).load_error() == ""


def test_lint_refuses_a_built_in_that_regorus_lacks(tmp_path):
    lookup(tmp_path, 'time.parse_rfc3339_ns("2026-01-01T00:00:00Z")')
    rule = (tmp_path / "a.rego").read_text()
    (tmp_path / "a.rego").write_text(f"{rule}# semver.compare(\n")
    assert load_errors(tmp_path) == ["a.rego: regorus does not have the built-in time.parse_rfc3339_ns"]
    assert load_errors(tmp_path, "opa") == []


def test_the_list_of_missing_built_ins_is_true_of_the_installed_regorus(tmp_path):
    done = subprocess.run([shutil.which("opa") or "", "capabilities", "--current"], capture_output=True, check=True)
    lacking = set()
    for built_in in json.loads(done.stdout)["builtins"]:
        if built_in.get("infix"):
            continue
        arguments = [f"a{n}" for n in range(len(built_in["decl"].get("args", [])))]
        binds = "".join(f"\t{a} := input.x\n" for a in arguments)
        body = f"r if {{\n{binds}\t{built_in['name']}({', '.join(arguments)})\n}}\n"
        (tmp_path / "a.rego").write_text(f"package rules.a\nimport rego.v1\n{body}")
        try:
            RegoEngine(tmp_path, processes=1, verify=False).evaluate({"x": "a"})
        except EvaluationError:
            # the reason is kept from the error on purpose: ask the process for it
            rules = RegoEngine(tmp_path, processes=1, verify=False)
            if "could not find function" in rules._ask(json.dumps({"x": "a"})):  # noqa: SLF001
                lacking.add(built_in["name"])
    assert lacking == engine.NOT_IN_REGORUS


def test_a_build_is_accepted_only_by_the_engine_it_was_made_for(tmp_path):
    rules = tmp_path / "rules"
    shutil.copytree(RULES, rules)
    assert build(rules, CATALOG, engine_name="opa") == []
    RegoEngine(rules, engine="opa").check_build(CATALOG.digest())
    with pytest.raises(EvaluationError, match="built for the engine 'opa', not 'regorus'"):
        RegoEngine(rules)


def test_a_pass_that_waited_too_long_for_a_process_keeps_it(tmp_path):
    (tmp_path / "a.rego").write_text("package rules.a\nimport rego.v1\n")
    rules = RegoEngine(tmp_path, processes=1, verify=False)
    rules.evaluate({})
    child = rules._idle.get()  # noqa: SLF001 - another pass is using the only process
    token = DEADLINE.set(time.monotonic() + 0.1)

    try:
        with pytest.raises(EngineBusyError):
            rules.evaluate({})
    finally:
        DEADLINE.reset(token)

    assert child is not None
    assert child.process.poll() is None
    rules._idle.put(child)  # noqa: SLF001
    assert rules.evaluate({}).emits == []


def calling(folder, body, imports="import data.system\n"):
    """A rules folder with one rule that holds when `body` does."""
    head = f"package rules.a.b\n\n{imports}import rego.v1\n\n"
    rule = f'emit contains {{"name": "derived.a.same", "rule": "a.same"}} if {{\n\t{body}\n}}\n'
    (folder / "a.rego").write_text(head + rule)
    return folder


@pytest.mark.parametrize(
    ("body", "fires"),
    [
        ('system.name_similarity(input.a.one, "jose pereira")', True),
        ('system.name_similarity(input.a.one, "Jane Smith")', False),
        ('system.name_similarity_at("John Smith", "Jon Smyth", 0.9)', True),
        ("system.name_similarity(null, null)", False),
        ('not system.name_similarity(input.a.missing, "Ana")', True),  # the call is undefined
    ],
)
def test_rules_call_the_functions_of_the_library(tmp_path, body, fires):
    rules = RegoEngine(calling(tmp_path, body), processes=1, verify=False)

    assert bool(rules.evaluate({"a": {"one": "José Pereira"}}).emits) is fires
    assert load_errors(tmp_path) == []
    assert type_errors(tmp_path, "{}") == []


def test_a_name_too_long_to_compare_is_stopped_by_the_limits(tmp_path):
    body = "system.name_similarity(input.a.one, input.a.other)"
    rules = RegoEngine(calling(tmp_path, body), processes=1, verify=False, timeout=1)

    with pytest.raises(EvaluationError, match="needed more than"):
        rules.evaluate({"a": {"one": "a" * 1_000_000, "other": "b" * 1_000_000}})


@pytest.mark.parametrize("name", ["opa", "regopy"])
def test_an_engine_without_the_functions_refuses_the_rules(tmp_path, name):
    calling(tmp_path, 'system.name_similarity("a", "a")')

    with pytest.raises(EvaluationError, match="only the regorus engine"):
        RegoEngine(tmp_path, verify=False, engine=name)
    assert load_errors(tmp_path, name) == ["rules use system functions, which only the regorus engine runs"]


def test_a_mention_in_a_comment_or_text_is_no_use(tmp_path):
    calling(tmp_path, '"data.system" != "x" # data.system', imports="")

    assert not engine.uses_functions(tmp_path)


@pytest.mark.parametrize(
    ("imports", "body", "error"),
    [
        ("import data.system\n", 'system.name_similarty("a", "a")', "undefined function"),
        ("import data.system\n", 'system.name_similarity("a")', "arity"),
        ("", 'system.name_similarity("a", "a")', "undefined function"),
    ],
)
def test_type_check_refuses_a_wrong_call(tmp_path, imports, body, error):
    calling(tmp_path, body, imports)

    assert error in type_errors(tmp_path, "{}")[0]


@pytest.mark.parametrize(
    ("imports", "body", "errors"),
    [
        ("import data.system\n", 'system.name_similarity("a", "a")', []),
        (
            "import data.system as r\n",
            'r.name_similarity("a", "a")',
            ["import data.system as r: import it without an alias"],
        ),
        ("", 'data.system.name_similarity("a", "a")', ["import data.system and call system.<name>"]),
    ],
)
def test_lint_allows_only_the_plain_import_of_the_functions(tmp_path, imports, body, errors):
    assert analyze(calling(tmp_path, body, imports))[0].bad_paths == errors


@pytest.mark.parametrize(
    ("body", "compared"),
    [('system.name_similarity("a", "a")', False), ('input.a.one == "x"', True)],
)
def test_scenarios_are_compared_with_opa_only_without_library_functions(tmp_path, monkeypatch, body, compared):
    def fail(_self, _facts):
        msg = "asked"
        raise EvaluationError(msg)

    monkeypatch.setattr(OpaReference, "evaluate", fail)
    monkeypatch.setattr("regosaga.app.evaluation.coverage.evaluate", lambda rules, *_: rules.evaluate({}))
    calling(tmp_path, body, imports="" if compared else "import data.system\n")

    found = scenario_errors(tmp_path, CATALOG, [], {"s": {}}, replay=lambda _c, rules, _s: rules.evaluate({}) and [])

    assert bool(found) is compared


def test_the_functions_are_part_of_the_build_and_their_name_is_reserved():
    assert "adapters/connectors/rego/functions.py" in compat.EVALUATION_FILES
    with pytest.raises(InvalidFactError, match="reserved"):
        Catalog.from_aggregates(Aggregate("system", facts=(FactType("derived.system.x", None, "x"),)))
