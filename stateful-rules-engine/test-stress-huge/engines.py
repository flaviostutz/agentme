"""Compares rules engines on one generated system: regopy, OPA as a server, OPA compiled to WASM and Regorus.

usage: python engines.py <app> [items]        prints one JSON line per engine
needs: `wasmtime` and, for Regorus, a wheel built from github.com/microsoft/regorus on PYTHONPATH; `opa` on the path

Each engine runs in a process of its own, so that load time and peak memory are its own.
"""

import hashlib
import http.client
import json
import multiprocessing
import re
import socket
import statistics
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from probe import events_of, facts_of
from run import load

from stateful_rules.adapters.connectors.rego import engine as rego
from stateful_rules.adapters.connectors.rego.analyze import opa_binary

PARALLEL = 8
BUDGET_S = 8.0  # how long repeated evaluations may take, per figure


def rss_mb(pid: int | str = "self") -> int:
    for line in Path(f"/proc/{pid}/status").read_text().splitlines():
        if line.startswith("VmHWM"):
            return int(line.split()[1]) // 1024
    return 0


def timed(function):
    start = time.perf_counter()
    value = function()
    return value, time.perf_counter() - start


def outputs_of(tree: dict, packages: list[str]) -> str:
    found = rego.collect(tree, packages)
    lines = sorted(json.dumps(o, sort_keys=True) for o in [*found.emits, *found.tasks])
    return f"{len(lines)}:{hashlib.sha256(''.join(lines).encode()).hexdigest()[:10]}"


class Regopy:
    """As the library runs it today: a new interpreter with every module on each evaluation."""

    def __init__(self, files: list[Path], _work: Path) -> None:
        from regopy import Interpreter  # noqa: PLC0415

        self.interpreter, self.modules = Interpreter, {p.as_posix(): p.read_text() for p in files}
        self.extra: dict = {}

    def evaluate(self, text: str) -> dict:
        interpreter = self.interpreter()
        for name, source in self.modules.items():
            interpreter.add_module(name, source)
        interpreter.set_input_term(text)
        output = interpreter.query("data.rules")
        if not output.ok():
            raise RuntimeError(str(output)[:300])
        return json.loads(str(output))["expressions"][0]


class Server:
    """`opa run --server`, asked over HTTP on the loopback; one connection per calling thread."""

    def __init__(self, files: list[Path], _work: Path) -> None:
        with socket.socket() as free:
            free.bind(("127.0.0.1", 0))
            self.port = free.getsockname()[1]
        command = [opa_binary(), "run", "--server", "--log-level", "error", "--skip-version-check"]
        self.process = subprocess.Popen([*command, "--addr", f"127.0.0.1:{self.port}", *map(str, files)])
        self.local, self.extra = threading.local(), {}
        while True:
            try:
                self.ask("GET", "/health")
                return
            except OSError:
                self.local = threading.local()
                if self.process.poll() is not None:
                    raise
                time.sleep(0.01)

    def ask(self, method: str, path: str, body: str | None = None) -> bytes:
        if not hasattr(self.local, "connection"):
            self.local.connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=600)
        self.local.connection.request(method, path, body, {"Content-Type": "application/json"})
        answer = self.local.connection.getresponse()
        data = answer.read()
        if answer.status != 200:
            raise RuntimeError(data[:300])
        return data

    def evaluate(self, text: str) -> dict:
        return json.loads(self.ask("POST", "/v1/data/rules", '{"input":' + text + "}"))["result"]


class Wasm:
    """`opa build -t wasm`, run by wasmtime; one instance per calling thread."""

    def __init__(self, files: list[Path], work: Path) -> None:
        import wasmtime  # noqa: PLC0415

        self.wt, bundle = wasmtime, work / "bundle.tar.gz"
        command = [opa_binary(), "build", "-t", "wasm", "-e", "rules", "-o", str(bundle), *map(str, files)]
        _, build_s = timed(lambda: subprocess.run(command, check=True, capture_output=True))
        with tarfile.open(bundle) as tar:
            code = tar.extractfile("/policy.wasm").read()
        self.engine = wasmtime.Engine()
        self.module, compile_s = timed(lambda: wasmtime.Module(self.engine, code))
        stored = self.module.serialize()
        _, reload_s = timed(lambda: wasmtime.Module.deserialize(self.engine, stored))
        self.local = threading.local()
        self.extra = {"opa_build_s": round(build_s, 2), "compile_s": round(compile_s, 2),
                      "load_precompiled_s": round(reload_s, 3), "wasm_kb": len(code) // 1024}  # fmt: skip
        builtins = self.instance()["builtins"]
        if builtins:
            msg = f"built-ins the host would have to provide: {builtins}"
            raise RuntimeError(msg)

    def instance(self) -> dict:
        if hasattr(self.local, "value"):
            return self.local.value
        wt, store = self.wt, self.wt.Store(self.engine)
        imports, memory = [], None

        def refused(*_args):
            msg = "the module called a host function"
            raise RuntimeError(msg)

        for needed in self.module.imports:
            if isinstance(needed.type, wt.MemoryType):
                memory = wt.Memory(store, needed.type)
                imports.append(memory)
            else:
                imports.append(wt.Func(store, needed.type, refused))
        exports = wt.Instance(store, self.module, imports).exports(store)
        value = {"store": store, "memory": memory, "exports": exports}
        value["data"] = self.value_of(value, b"{}")
        value["base"] = exports["opa_heap_ptr_get"](store)
        listed = exports["opa_json_dump"](store, exports["builtins"](store))
        value["builtins"] = json.loads(self.string(value, listed))
        value["base"] = exports["opa_heap_ptr_get"](store)
        self.local.value = value
        return value

    def write(self, value: dict, at: int, data: bytes) -> None:
        memory, store = value["memory"], value["store"]
        short = at + len(data) - memory.data_len(store)
        if short > 0:
            memory.grow(store, short // 65536 + 1)
        memory.write(store, data, at)

    def value_of(self, value: dict, text: bytes) -> int:
        store, exports = value["store"], value["exports"]
        at = exports["opa_malloc"](store, len(text))
        self.write(value, at, text)
        return exports["opa_json_parse"](store, at, len(text))

    def string(self, value: dict, at: int) -> bytes:
        memory, store, parts = value["memory"], value["store"], []
        while True:
            chunk = bytes(memory.read(store, at, min(at + 65536, memory.data_len(store))))
            end = chunk.find(0)
            if end >= 0:
                return b"".join([*parts, chunk[:end]])
            parts.append(chunk)
            at += len(chunk)

    def evaluate(self, text: str) -> dict:
        value, data = self.instance(), text.encode()
        store, base = value["store"], value["base"]
        self.write(value, base, data)
        found = value["exports"]["opa_eval"](store, 0, 0, value["data"], base, len(data), base + len(data), 0)
        return json.loads(self.string(value, found))[0]["result"]


class Regorus:
    """Microsoft's interpreter in Rust: modules parsed once, one engine per calling thread."""

    def __init__(self, files: list[Path], _work: Path) -> None:
        import regorus  # noqa: PLC0415

        self.regorus, self.modules = regorus, [(p.as_posix(), p.read_text()) for p in files]
        self.local, self.extra = threading.local(), {}
        self.instance()

    def instance(self):
        if not hasattr(self.local, "value"):
            engine = self.regorus.Engine()
            for name, source in self.modules:
                engine.add_policy(name, source)
            self.local.value = engine
        return self.local.value

    def evaluate(self, text: str) -> dict:
        engine = self.instance()
        engine.set_input_json(text)
        return json.loads(engine.eval_query_as_json("data.rules"))["result"][0]["expressions"][0]["value"]


class RegorusVm(Regorus):
    """Regorus compiled for its virtual machine, which runs one rule set at a time."""

    def instance(self):
        if not hasattr(self.local, "value"):
            if not hasattr(self, "stored"):
                self.points = []
                for _, source in self.modules:
                    if package := re.search(r"^package\s+(rules\.[\w.]+)", source, re.MULTILINE):
                        found = set(re.findall(r"^(emit|task) contains", source, re.MULTILINE))
                        self.points += [f"data.{package.group(1)}.{rule}" for rule in sorted(found)]
                compiled, spent = timed(lambda: self.regorus.Program.compile_from_modules("{}", self.modules, self.points))
                self.stored = compiled.serialize_binary()
                self.extra = {"compile_s": round(spent, 3), "entry_points": len(self.points),
                              "program_kb": len(self.stored) // 1024}  # fmt: skip
            # the objects cannot cross threads: each one loads the compiled program for itself
            vm = self.regorus.Rvm()
            vm.load_program(self.regorus.Program.deserialize_binary(self.stored)[0])
            self.local.value = vm
        return self.local.value

    def evaluate(self, text: str) -> dict:
        vm, tree = self.instance(), {}
        vm.set_input_json(text)
        for point in self.points:
            *path, rule = point.split(".")[2:]
            node = tree
            for part in path:
                node = node.setdefault(part, {})
            node[rule] = json.loads(vm.execute_entry_point(point))
        return tree


ENGINES = {"regopy": Regopy, "opa-server": Server, "wasm": Wasm, "regorus": Regorus, "regorus-vm": RegorusVm}


# bindings that keep the interpreter lock: their parallel use means processes, forked after the engine is loaded
FORKED = ("regopy", "regorus", "regorus-vm")
_forked: tuple = ()


def _call_forked(_number: int) -> None:
    engine, text = _forked
    engine.evaluate(text)


def throughput(name: str, engine, text: str, calls: int) -> float:
    global _forked  # noqa: PLW0603 - how a forked process gets the engine
    if name in FORKED:
        _forked = (engine, text)
        with multiprocessing.get_context("fork").Pool(PARALLEL) as pool:
            _, total = timed(lambda: pool.map(_call_forked, range(calls), chunksize=1))
    else:
        with ThreadPoolExecutor(PARALLEL) as pool:
            _, total = timed(lambda: list(pool.map(lambda _: engine.evaluate(text), range(calls))))
    return calls / total


def measure(name: str, app: Path, items: int | None) -> dict:
    info, root, catalog, _ = load(app)
    text = json.dumps({"facts": facts_of(catalog, events_of(app, items))})
    files = [*rego.rule_files(rego.LIB_DIR), *rego.rule_files(root)]
    packages = rego.RegoEngine(root, processes=1, verify=False).packages
    with tempfile.TemporaryDirectory() as folder:
        engine, load_s = timed(lambda: ENGINES[name](files, Path(folder)))
        try:
            tree, first_s = timed(lambda: engine.evaluate(text))
            spent: list[float] = []
            while len(spent) < 30 and sum(spent) + first_s < BUDGET_S:
                spent.append(timed(lambda: engine.evaluate(text))[1])
            warm = statistics.median(spent) if spent else first_s
            figures = {"engine": name, "load_s": round(load_s, 3), "first_eval_s": round(first_s, 3),
                       "eval_ms": round(warm * 1000, 1), "outputs": outputs_of(tree, packages),
                       "input_kb": len(text) // 1024, **engine.extra}  # fmt: skip
            # the peak of the process before the parallel calls, which load more copies
            figures["one_mb"] = rss_mb(engine.process.pid) if name == "opa-server" else rss_mb()
            if warm < 2:
                calls = max(PARALLEL * 2, min(400, int(BUDGET_S / warm)))
                figures["per_second_8"] = round(throughput(name, engine, text, calls), 1)
            figures["peak_mb"] = rss_mb(engine.process.pid) if name == "opa-server" else rss_mb()
        finally:
            if name == "opa-server":
                engine.process.kill()
    return figures


if __name__ == "__main__":
    app = Path(sys.argv[1]).resolve()
    if sys.argv[2:3] == ["--one"]:
        print(json.dumps(measure(sys.argv[3], app, int(sys.argv[4]) or None)))
        sys.exit()
    items = sys.argv[2] if len(sys.argv) > 2 else "0"
    for name in ENGINES:
        command = [sys.executable, __file__, str(app), "--one", name, items]
        try:
            done = subprocess.run(command, capture_output=True, text=True, timeout=600)
            line = done.stdout.strip().splitlines()[-1] if done.returncode == 0 else None
            print(line or json.dumps({"engine": name, "error": done.stderr.strip()[-400:]}), flush=True)
        except subprocess.TimeoutExpired:
            print(json.dumps({"engine": name, "error": "no result within 600 s"}), flush=True)
