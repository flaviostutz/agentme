"""The data a worker evaluates with, and the pieces of it that go into session histories.

A pass works on one snapshot. A session keeps the version and a digest of each data fact it was evaluated with,
and never goes back: a worker with an older version loads again, and fails the pass if it is still older.
"""

import hashlib
import json
import threading
import time
from collections import deque
from collections.abc import Callable
from typing import Any, NamedTuple

from regosaga import Data, EvaluationError, InvalidFactError, RulesEngine
from temposaga.app.facts.catalog import Catalog

# returns the data and its version, which grows with every change; files alone are version 0
Loader = Callable[[], tuple[Data, int]]
PIECE_CHARS = 400_000  # of ASCII JSON, so also bytes; a Temporal payload takes 2 MB


class Loaded(NamedTuple):
    """One snapshot: its version, the engine that reads it, and each data fact as text with its digest."""

    version: int
    engine: RulesEngine
    texts: dict[str, str]
    digests: dict[str, str]


def _digest(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()[:16]


class DataStore:
    """The current snapshot of one worker, and the one before it, whose pieces may still be asked for."""

    def __init__(self, catalog: Catalog, engine: RulesEngine, loader: Loader | None) -> None:
        """loader: None when the engine already has all its data."""
        self.catalog, self.engine, self.loader = catalog, engine, loader
        self._lock = threading.Lock()
        self._loads: deque[int] = deque(maxlen=1000)  # milliseconds each load of the data took
        try:
            if loader is None and not hasattr(engine, "given"):  # an engine that holds no data
                self.current = Loaded(0, engine, {}, {})
            elif loader is None:
                self.current = self._snapshot(engine.given, 0, engine)  # ty: ignore[missing-attribute]
            else:
                self.current = self._load()
        except InvalidFactError as error:
            msg = f"the data cannot be used: {error}"
            raise RuntimeError(msg) from error
        self._previous = self.current

    def _snapshot(self, data: Data, version: int, engine: RulesEngine) -> Loaded:
        if self.catalog.data_models or data:
            self.catalog.validate_data(data)
        texts = {
            f"data.{aggregate}.{name}": json.dumps(value, sort_keys=True)
            for aggregate, named in data.items()
            for name, value in named.items()
        }
        return Loaded(version, engine, texts, {name: _digest(text) for name, text in texts.items()})

    def _load(self) -> Loaded:
        started = time.perf_counter()
        data, version = self.loader()  # ty: ignore[not-callable] - only with a loader
        engine: Any = self.engine
        loaded = self._snapshot(data, version, engine.with_data(data))
        self._loads.append(int((time.perf_counter() - started) * 1000))
        return loaded

    def drain_loads(self) -> list[int]:
        """Milliseconds of the loads since the last call."""
        with self._lock:
            found = list(self._loads)
            self._loads.clear()
        return found

    def _reload(self) -> None:
        try:
            found = self._load()
        except Exception as error:
            msg = f"the data could not be loaded again: {type(error).__name__}"
            raise EvaluationError(msg) from error
        if found.version >= self.current.version:
            self._previous, self.current = self.current, found

    def at_least(self, version: int) -> Loaded:
        """A snapshot no older than `version`; raises EvaluationError when there is none."""
        with self._lock:
            if self.current.version < version and self.loader is not None:
                self._reload()
            if self.current.version < version:
                msg = f"the data of this worker, version {self.current.version}, is older than version {version}"
                raise EvaluationError(msg)
            return self.current

    def piece(self, name: str, digest: str, number: int) -> dict[str, Any]:
        """One piece of the text of a data fact; an empty digest stands for a fact that is gone."""
        if not digest:
            return {"text": "null", "pieces": 1}
        with self._lock:
            if not self._holds(name, digest) and self.loader is not None:
                self._reload()  # another worker loaded it later than this one
            for loaded in (self.current, self._previous):
                if loaded.digests.get(name) == digest:
                    text = loaded.texts[name]
                    return {"text": text[number * PIECE_CHARS : (number + 1) * PIECE_CHARS], "pieces": _pieces(text)}
        msg = f"this worker does not have the recorded value of {name}"
        raise EvaluationError(msg)

    def _holds(self, name: str, digest: str) -> bool:
        return digest in (self.current.digests.get(name), self._previous.digests.get(name))


def _pieces(text: str) -> int:
    return max(1, -(-len(text) // PIECE_CHARS))


def data_changes(before: dict[str, Any] | None, loaded: Loaded) -> list[dict[str, Any]]:
    """What a history has to record: the data facts that differ from those the session was evaluated with."""
    old = (before or {}).get("facts", {})
    found = []
    for name in sorted({*old, *loaded.digests}):
        digest = loaded.digests.get(name, "")
        if old.get(name, "") != digest:
            pieces = _pieces(loaded.texts[name]) if digest else 1
            found.append({"name": name, "digest": digest, "version": loaded.version, "pieces": pieces})
    return found
