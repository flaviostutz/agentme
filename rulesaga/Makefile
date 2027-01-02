SHELL := /bin/bash
export UV_PROJECT_ENVIRONMENT := $(abspath .)/.venv
UV := mise exec -- uv
PACKAGES := regosaga temposaga

all: build lint test

setup:
	mise install
	$(MAKE) install

install:
	$(UV) sync --all-packages --frozen --all-extras --dev

build: install
	rm -rf dist
	$(UV) build --all-packages --out-dir dist

lint: install
	$(UV) run --all-packages ruff format --check .
	$(UV) run --all-packages ruff check .
	@set -e; for package in $(PACKAGES); do $(MAKE) -C $$package lint; done
	$(UV) run --all-packages pip-audit --skip-editable

lint-fix: install
	$(UV) run --all-packages ruff format .
	$(UV) run --all-packages ruff check . --fix

test-unit: install
	@set -e; for package in $(PACKAGES); do $(MAKE) -C $$package test-unit; done

test-integration test-stress-attack test-stress-postgres benchmark test-stress-huge-temporal: install
	$(MAKE) -C temposaga $@

test-examples: build
	@set -e; for example in examples/*/; do $(MAKE) -C $$example run; done

# test-stress-huge: generated applications up to 6,000 rules and ladders, capped by LIMIT; see tests_stress_huge/README.md of each package
test-stress test-stress-huge: install
	@set -e; for package in $(PACKAGES); do $(MAKE) -C $$package $@; done

# odd rules and inputs on several engines, a few minutes; see regosaga/tests_stress_engines/README.md
test-stress-engines: install
	$(MAKE) -C regosaga $@

# test is the fast suite; test-integration and test-stress run apart and must pass before a release
test: test-unit test-examples

update-lockfile:
	$(UV) lock --upgrade

publish:
	$(UV) publish --trusted-publishing always $(PUBLISH_FLAGS) dist/*

clean:
	@set -e; for package in $(PACKAGES); do $(MAKE) -C $$package clean; done
	rm -rf .venv .cache dist

.PHONY: all setup install build lint lint-fix test test-unit test-integration test-stress test-stress-attack test-stress-postgres test-stress-huge test-stress-huge-temporal test-stress-engines test-examples benchmark update-lockfile publish clean
