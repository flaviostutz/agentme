"""Rules engine adapter for OPA Rego, run by one engine chosen when the ruleset is loaded.

`regorus` (the default) and `regopy` run in child processes, `opa` is one `opa eval` per evaluation. Nothing moves
from one engine to another: what the chosen one cannot do is a failed evaluation. The functions of `functions.py`
run on `regorus` only.
"""

import contextlib
import copy
import json
import queue
import re
import subprocess
import sys
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any

from regosaga.adapters.connectors.rego.functions import NAMESPACE
from regosaga.adapters.connectors.rego.opa import megabytes, opa_tree
from regosaga.app.evaluation.ports import EngineBusyError, Evaluation, EvaluationError, time_left
from regosaga.compat import app_digest, build_of, library_digest

ENGINES = ("regorus", "opa", "regopy")
DEFAULT_ENGINE = "regorus"
# built-ins of OPA that the `acceldata-regorus` wheel is built without; a test keeps this true
NOT_IN_REGORUS = frozenset(
    """
    all any array.flatten base64url.decode base64url.encode base64url.encode_no_pad cast_array
    cast_boolean cast_null cast_object cast_set cast_string crypto.hmac.equal crypto.hmac.md5
    crypto.hmac.sha1 crypto.hmac.sha256 crypto.hmac.sha512 crypto.md5 crypto.parse_private_keys
    crypto.sha1 crypto.sha256 crypto.x509.parse_and_verify_certificates
    crypto.x509.parse_and_verify_certificates_with_options crypto.x509.parse_certificate_request
    crypto.x509.parse_certificates crypto.x509.parse_keypair crypto.x509.parse_rsa_private_key
    graph.reachable graph.reachable_paths graphql.is_valid graphql.parse graphql.parse_and_verify
    graphql.parse_query graphql.parse_schema graphql.schema_is_valid http.send internal.print
    internal.template_string internal.test_case io.jwt.decode io.jwt.decode_verify
    io.jwt.encode_sign io.jwt.encode_sign_raw io.jwt.verify_eddsa io.jwt.verify_es256
    io.jwt.verify_es384 io.jwt.verify_es512 io.jwt.verify_hs256 io.jwt.verify_hs384
    io.jwt.verify_hs512 io.jwt.verify_ps256 io.jwt.verify_ps384 io.jwt.verify_ps512
    io.jwt.verify_rs256 io.jwt.verify_rs384 io.jwt.verify_rs512 json.patch json.pointer_escape
    net.cidr_contains net.cidr_contains_matches net.cidr_expand net.cidr_intersects
    net.cidr_is_valid net.cidr_merge net.cidr_overlap net.lookup_ip_addr opa.runtime
    providers.aws.sign_req rand.intn re_match regex.globs_match rego.metadata.chain
    rego.metadata.rule rego.parse_module semver.compare semver.is_valid set_diff
    strings.render_template strings.split_n time.add_date time.clock time.date time.diff time.format
    time.now_ns time.parse_duration_ns time.parse_ns time.parse_rfc3339_ns time.weekday uri.is_valid
    uri.parse urlquery.decode urlquery.decode_object urlquery.encode urlquery.encode_object
    uuid.parse uuid.rfc4122 walk yaml.is_valid yaml.marshal yaml.unmarshal
    """.split()  # noqa: SIM905 - a hundred quoted names would be harder to read
)
_TEXT_OR_COMMENT = re.compile(r'"(?:\\.|[^"\\\n])*"|`[^`]*`|#[^\n]*')
_PACKAGE = re.compile(r"^package\s+([\w.]+)", re.MULTILINE)
_LIBRARY_FUNCTIONS = re.compile(rf"(?<![\w.])data\.{NAMESPACE}(?!\w)")
_ONLY_REGORUS = f"rules use {NAMESPACE} functions, which only the regorus engine runs"


def rule_files(rules_dir: Path) -> list[Path]:
    """Rego files of a ruleset, without OPA tests."""
    return sorted(p for p in rules_dir.rglob("*.rego") if not p.name.endswith("_test.rego"))


def read_manifest(rules_dir: Path) -> dict[str, Any]:
    """`manifest.json` of a ruleset: what the engine needs to run it."""
    return json.loads((rules_dir / "manifest.json").read_text())


def write_manifest(rules_dir: Path, records: dict[str, Any]) -> None:
    """Record what was built."""
    (rules_dir / "manifest.json").write_text(json.dumps(records) + "\n")


def load_errors(rules_dir: Path, engine: str = DEFAULT_ENGINE) -> list[str]:
    """Rules files that the engine used at run time does not accept."""
    if engine != "regorus" and uses_functions(rules_dir):
        return [_ONLY_REGORUS]
    whole = RegoEngine(rules_dir, processes=1, verify=False, engine=engine)
    if engine == "regorus" and (lacking := _unsupported(rules_dir, whole.modules)):
        return lacking  # it would only say so when an evaluation reaches the call
    everything, found = dict(whole.modules), whole.load_error()
    if not found:
        return []
    errors = []
    for path in rule_files(rules_dir):  # name the file at fault
        alone = RegoEngine(rules_dir, processes=1, verify=False, engine=engine)
        alone.modules = {path.as_posix(): everything[path.as_posix()]}
        if problem := alone.load_error():
            errors.append(f"{path.relative_to(rules_dir)}: {engine} cannot run it: {problem}")
    return errors or [f"{engine} cannot run the rules: {found}"]


def uses_functions(rules_dir: Path | str) -> bool:
    """Whether the rules call functions of the library, which `opa` and `regopy` do not have."""
    return any(
        _LIBRARY_FUNCTIONS.search(_TEXT_OR_COMMENT.sub('""', path.read_text())) for path in rule_files(Path(rules_dir))
    )


def _unsupported(rules_dir: Path, modules: dict[str, str]) -> list[str]:
    code = {name: _TEXT_OR_COMMENT.sub('""', source) for name, source in modules.items()}
    # a function of the rules may carry the name of a built-in that is missing
    own = {name for source in code.values() for name in re.findall(r"^(\w+)\(", source, re.MULTILINE)}
    return [
        f"{Path(file).relative_to(rules_dir)}: regorus does not have the built-in {name}"
        for file, source in code.items()
        for name in sorted(set(re.findall(r"(?<![\w.])([a-z_][\w.]*)\(", source)) & NOT_IN_REGORUS - own)
    ]


def collect(tree: dict[str, Any], packages: list[str]) -> Evaluation:
    """Gather the `emit` and `task` sets of every rules package from a `data.rules` tree."""
    emits: list[dict[str, Any]] = []
    tasks: list[dict[str, Any]] = []
    for package in packages:
        node: Any = tree
        for part in package.split(".")[1:]:
            node = node.get(part, {})
        emits += node.get("emit", [])
        tasks += node.get("task", [])
    for output in emits + tasks:
        if "name" not in output or "rule" not in output:
            msg = f"rule output without name or rule id: {sorted(output)}"
            raise EvaluationError(msg)
    return Evaluation(emits, tasks)


class _Child:
    """One evaluation process."""

    def __init__(self, engine: str, modules: dict[str, str], data: str, loads: "deque[int]") -> None:
        self.data = data
        self.loads, self.started = loads, time.monotonic()
        self.ready = False
        command = [sys.executable, str(Path(__file__).with_name("child.py"))]
        self.process = subprocess.Popen(  # noqa: S603 - our own file
            command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf-8", start_new_session=True
        )
        self.ask(json.dumps({"engine": engine, "modules": modules, "data": data}), answer=False)

    def ask(self, line: str, *, answer: bool = True) -> str:
        if self.process.stdin is None or self.process.stdout is None:
            return ""
        self.process.stdin.write(line + "\n")
        self.process.stdin.flush()
        if not answer:
            return ""
        if not self.ready:
            if not self.process.stdout.readline():
                return ""  # it died while loading
            self.ready = True
            self.loads.append(int((time.monotonic() - self.started) * 1000))
        return self.process.stdout.readline()

    def stop(self) -> None:
        self.process.kill()
        with contextlib.suppress(OSError):  # unsent bytes of a dead process
            self.process.communicate()

    def megabytes(self) -> int:
        """Memory in use; 0 where the system does not tell."""
        return megabytes(self.process.pid)


class RegoEngine:
    """A ruleset loaded from a directory, evaluated by up to `processes` processes of one engine."""

    command = "regosaga"  # whose `build` writes the manifest this engine accepts

    def __init__(  # noqa: PLR0913
        self,
        rules_dir: Path | str,
        *,
        processes: int = 4,
        timeout: float = 10,
        max_mb: int = 1024,
        verify: bool = True,
        data: dict[str, Any] | None = None,
        engine: str = DEFAULT_ENGINE,
    ) -> None:
        """`timeout` limits one evaluation. A pass needs a few, so keep it well below `pass_timeout`.

        `max_mb` limits the memory of one process (Linux only).
        `verify=False` is for build and lint, which run rules before they are recorded.
        `data` is `{aggregate: {name: value}}`, read by rules as `data.<aggregate>.<name>`; not checked here.
        `engine` is one of `ENGINES`. A build is made for one engine, and only that one accepts it.
        """
        if engine not in ENGINES:
            msg = f"unknown rules engine {engine!r}: one of {', '.join(ENGINES)}"
            raise EvaluationError(msg)
        self.engine_name = engine
        self.rules_dir = Path(rules_dir)
        if engine != "regorus" and uses_functions(self.rules_dir):
            raise EvaluationError(_ONLY_REGORUS)
        recorded = (self.rules_dir / "manifest.json").exists()
        if verify and not recorded:
            msg = f"no manifest.json: run `{self.command} build` ({self.rules_dir})"
            raise EvaluationError(msg)
        manifest = read_manifest(self.rules_dir) if recorded else {}
        if verify and not {"build", "depends_on"} <= set(manifest):
            msg = f"manifest.json is incomplete: run `{self.command} build` ({self.rules_dir})"
            raise EvaluationError(msg)
        if verify and manifest.get("engine") != engine:
            msg = (
                f"manifest.json was built for the engine {manifest.get('engine')!r}, not {engine!r}: "
                f"run `{self.command} build --engine {engine}` ({self.rules_dir})"
            )
            raise EvaluationError(msg)
        # compared by the processor, which has the catalog too
        self.build: str | None = manifest["build"] if verify else None
        self.inputs: list[str] = manifest.get("inputs", [])  # read by rules, recorded by build
        self.depends_on: dict[str, list[str]] = manifest.get("depends_on", {})  # derived from rules by build
        self.app = self.app_digest(self.depends_on) if verify else ""
        self.rule_count: int | None = manifest.get("rules")  # rules that write an output, counted by build
        # milliseconds each rules process took to start and load; shared by the copies `with_data` makes
        self.loads: deque[int] = deque(maxlen=1000)
        self.modules = {path.as_posix(): path.read_text() for path in rule_files(self.rules_dir)}
        self._load(data or {})
        found = (_PACKAGE.search(source) for source in self.modules.values())
        self.packages = sorted({m.group(1) for m in found if m and m.group(1).startswith("rules.")})
        self.timeout = timeout
        self.max_mb = max_mb
        self.processes = processes
        self._idle: queue.LifoQueue[_Child | None] = queue.LifoQueue()
        for _ in range(processes):
            self._idle.put(None)  # started on first use

    def drain_loads(self) -> list[int]:
        """Milliseconds of the loads since the last call."""
        found = []
        with contextlib.suppress(IndexError):
            while True:
                found.append(self.loads.popleft())
        return found

    def with_data(self, data: dict[str, Any]) -> "RegoEngine":
        """The same ruleset with other data; both share the processes, which are replaced as they are needed."""
        other = copy.copy(self)
        other._load(data)  # noqa: SLF001 - a copy of this object
        return other

    def _load(self, data: dict[str, Any]) -> None:
        self.given = data
        self.data = json.dumps(data, ensure_ascii=False)

    def check_build(self, catalog_digest: str) -> None:
        """Refuse to run when the application, the catalog or the library are not the ones `build` saw."""
        if self.build is not None and self.build != build_of(
            self.app, catalog_digest, self.library_digest(), self.engine_name
        ):
            msg = (
                f"the application, the catalog or the library changed since the last build: run `{self.command} build`"
            )
            raise EvaluationError(msg)

    def app_digest(self, depends_on: dict[str, list[str]]) -> str:
        """Fingerprint of the application folder."""
        return app_digest(self.rules_dir, depends_on)

    def library_digest(self) -> str:
        """Fingerprint of the library code evaluations depend on."""
        return library_digest()

    def evaluate(self, facts: dict[str, Any]) -> Evaluation:
        """Evaluate every rules package with the facts as `input`."""
        # text goes as it is: regopy does not decode \uXXXX escapes, so "é" would not equal "é" in a rule
        line = json.dumps(facts, ensure_ascii=False)
        line = line.encode("utf-8", "replace").decode()  # half a surrogate pair cannot be written
        if self.engine_name == "opa":
            return self._evaluate_with_opa(line)
        # a process that died, for example in a shutdown, says nothing about the rules: try a new one
        answer = self._ask(line) or self._ask(line)
        if not answer:
            msg = "the rules process keeps dying"
            raise EvaluationError(msg)
        result = json.loads(answer)
        if "error" in result:
            msg = f"rule evaluation failed: {result['error']}"
            raise EvaluationError(msg)
        return collect(result["tree"], self.packages)

    def _evaluate_with_opa(self, line: str) -> Evaluation:
        slot = self._take()  # no more than `processes` at a time
        try:
            tree = opa_tree(list(map(Path, self.modules)), self.data, line, self._limit(), self.max_mb)
        except EvaluationError as error:
            if str(error).startswith("opa eval failed"):  # the words of opa may quote facts
                msg = "rule evaluation failed: <error>"
                raise EvaluationError(msg) from None
            raise
        finally:
            self._idle.put(slot)
        return collect(tree, self.packages)

    def _take(self) -> "_Child | None":
        """A free process. Waiting ends with the time of the pass, and no process is touched then."""
        with contextlib.suppress(queue.Empty):
            return self._idle.get_nowait()
        left = time_left()
        try:
            child = self._idle.get(timeout=None if left is None else max(left, 0))
        except queue.Empty:
            child = None
        else:
            left = time_left()
            if left is None or left > 0:
                return child
            self._idle.put(child)
        msg = "no rules process became free in the time of the pass"
        raise EngineBusyError(msg)

    def _limit(self) -> float:
        """Seconds the next evaluation may take."""
        left = time_left()
        return self.timeout if left is None else max(min(self.timeout, left), 0)

    def load_error(self) -> str:
        """Why the engine cannot load the modules, or run them without facts; empty when it can."""
        if self.engine_name == "opa":
            try:
                opa_tree(list(map(Path, self.modules)), self.data, "{}", self._limit(), self.max_mb)
            except EvaluationError as error:
                return str(error)[:200]  # there are no facts to quote
            return ""
        answer = json.loads(self._ask("{}") or '{"error": "the rules process died"}')
        detail = answer.get("detail", "")
        # where regopy and regorus put what is wrong
        found = re.search(r"errormsg \d+:([^)]*)", detail) or re.search(r"error: (.*)", detail)
        return (found.group(1) if found else answer.get("error", ""))[:200]

    def _ask(self, line: str) -> str:
        """Answer of a child process; empty when it died."""
        child = self._take()
        done, answer, verdict = threading.Event(), "", []
        limit = self._limit()
        try:
            if child is not None and child.data is not self.data:  # it holds the data of another snapshot
                child.stop()
                child = None
            child = child or _Child(self.engine_name, self.modules, self.data, self.loads)
            guard = threading.Thread(target=self._guard, args=(child, done, verdict, limit), daemon=True)
            guard.start()
            try:
                answer = child.ask(line)
            finally:
                done.set()
                guard.join()
        except OSError:
            pass  # it died before reading the question
        finally:
            if child is not None and not answer:
                child.stop()
                child = None  # the next evaluation starts a new one
            self._idle.put(child)
        if verdict and not answer:
            msg = f"one evaluation needed more than {verdict[0]}"
            raise EvaluationError(msg)
        return answer

    def _guard(self, child: _Child, done: threading.Event, verdict: list[str], limit: float) -> None:
        """Stop a process that takes too long or too much memory."""
        end = time.monotonic() + limit
        while not done.wait(max(0, min(0.1, end - time.monotonic()))):
            if time.monotonic() >= end:
                verdict.append(f"{limit:g} seconds")
            elif child.megabytes() > self.max_mb:
                verdict.append(f"{self.max_mb} MB")
            if verdict:
                child.process.kill()
                return
