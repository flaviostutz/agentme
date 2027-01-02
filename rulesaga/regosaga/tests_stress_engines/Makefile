SHELL := /bin/bash
# downloaded and built engines and the report, ignored by git
WORK ?= $(abspath ../../.tmp/test-stress-engines)
PYTHON := $(abspath ../../.venv/bin/python)
# the Regorus commit the figures in README.md were measured with
REGORUS_REF ?= a44ae53
LIBS := $(WORK)/pylib

all: test-stress-engines

install:
	$(MAKE) -C ../.. build
	mise exec -- uv pip install --quiet --python "$(PYTHON)" --target "$(LIBS)" wasmtime==51.0.0 cffi

# optional, needs cargo and git: Regorus is not on PyPI. Without it that engine is left out
regorus: install
	test -d "$(WORK)/regorus" || git clone --quiet https://github.com/microsoft/regorus.git "$(WORK)/regorus"
	git -C "$(WORK)/regorus" checkout --quiet $(REGORUS_REF)
	mise exec -- uv pip install --quiet --python "$(PYTHON)" --target "$(WORK)/maturin" "maturin>=1.16,<2"
	cd "$(WORK)/regorus/bindings/python" && CARGO_TARGET_DIR="$(WORK)/target" PYTHONPATH="$(WORK)/maturin" \
		"$(WORK)/maturin/bin/maturin" build --release --compatibility linux -i "$(PYTHON)" --out "$(WORK)/wheels"
	mise exec -- uv pip install --quiet --python "$(PYTHON)" --target "$(LIBS)" "$(WORK)"/wheels/regorus-*.whl
	rm -rf "$(WORK)/target"

# a few minutes; not part of test
test-stress-engines: install
	PYTHONPATH="$(LIBS)" "$(PYTHON)" attack.py "$(WORK)/report.jsonl"
	PYTHONPATH="$(LIBS)" "$(PYTHON)" normal.py "$(WORK)/normal.jsonl"
	PYTHONPATH="$(LIBS)" "$(PYTHON)" suite.py "$(WORK)/suite.jsonl"
	PYTHONPATH="$(LIBS)" "$(PYTHON)" known.py "$(WORK)/known.jsonl"

clean:
	rm -rf "$(WORK)"

.PHONY: all install regorus test-stress-engines clean
