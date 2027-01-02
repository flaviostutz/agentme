SHELL := /bin/bash
export UV_PROJECT_ENVIRONMENT := $(abspath ..)/.venv
UV := mise exec -- uv
RUN := $(UV) run --all-packages

all: build lint test

install:
	$(UV) sync --all-packages --frozen --all-extras --dev

build: install
	$(UV) build --package regosaga --out-dir ../dist

# format, style and CVE checks cover the whole workspace and run from ../Makefile
lint: install
	$(RUN) ruff check .
	$(RUN) ty check

lint-fix: install
	$(RUN) ruff format .
	$(RUN) ruff check . --fix

test-unit: install
	$(RUN) pytest tests -n auto --cov=src/regosaga --cov-branch --cov-report=term-missing --cov-fail-under=80

test: test-unit

test-stress: install
	$(RUN) pytest tests_stress -n auto

test-stress-engines:
	$(MAKE) -C tests_stress_engines $@

test-stress-huge:
	$(MAKE) -C tests_stress_huge $@

clean:
	rm -rf .cache

.PHONY: all install build lint lint-fix test test-unit test-stress test-stress-engines test-stress-huge clean
