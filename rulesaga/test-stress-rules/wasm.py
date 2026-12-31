"""A minimal Python host for rules that `opa` compiled to WASM.

It has no time or memory limit and provides no built-in: enough to compare results, not to run sessions.
"""

import json
import subprocess
import tarfile
import threading
from pathlib import Path

from rulesaga.adapters.connectors.rego.analyze import opa_binary


class Wasm:
    """`opa build -t wasm`, run by wasmtime."""

    def __init__(self, files: list[Path], work: Path, entry: str = "rules") -> None:
        import wasmtime  # noqa: PLC0415

        self.wt, bundle = wasmtime, work / "bundle.tar.gz"
        command = [opa_binary(), "build", "-t", "wasm", "-e", entry, "-o", str(bundle), *map(str, files)]
        subprocess.run(command, check=True, capture_output=True)  # noqa: S603 - fixed arguments
        with tarfile.open(bundle) as tar:
            code = tar.extractfile("/policy.wasm").read()
        self.engine = wasmtime.Engine()
        self.module = wasmtime.Module(self.engine, code)
        self.local = threading.local()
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
        value["output"] = self.value_of(value, b"{}")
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
        value, output = self.instance(), text.encode()
        store, base = value["store"], value["base"]
        self.write(value, base, data)
        found = value["exports"]["opa_eval"](store, 0, 0, value["output"], base, len(data), base + len(data), 0)
        return json.loads(self.string(value, found))[0]["result"]
