SHELL := /bin/bash
export UV_PROJECT_ENVIRONMENT := $(abspath ..)/.venv
UV := mise exec -- uv
export TEMPORAL_PORT ?= 17233
COMPOSE := docker compose -f tests_stress/postgres/compose.yaml

all: build lint test

install:
	$(UV) sync --project . --frozen --all-extras --dev

build: install
	rm -rf dist
	$(UV) build --project . --out-dir dist

lint: install
	$(UV) run --project . ruff format --check .
	$(UV) run --project . ruff check .
	$(UV) run --project . ty check
	$(UV) run --project . pip-audit

lint-fix: install
	$(UV) run --project . ruff format .
	$(UV) run --project . ruff check . --fix

# functional tests with the coverage gate
test-unit: install
	$(UV) run --project . pytest tests -n auto --cov=src/stateful_rules --cov-branch --cov-report=term-missing --cov-fail-under=80

# needs a real Temporal server: it starts a development server, or uses TEMPORAL_ADDRESS
test-integration: install
	$(UV) run --project . pytest tests_integration

# regressions of edge cases: concurrency, faulty parties, limits, restores, rule changes, dead ends, randomness
test-stress: install
	$(UV) run --project . pytest tests_stress -n auto

# only the hostile requests and floods found by attacking the system; test-stress runs them too
test-stress-attack: install
	$(UV) run --project . pytest tests_stress/attacks_test.py -n auto

# the real-server ones again on Temporal with Postgres, including a database restore; needs Docker
test-stress-postgres: install
	$(COMPOSE) up -d --wait
	TEMPORAL_ADDRESS=localhost:$(TEMPORAL_PORT) $(UV) run --project . pytest tests_integration tests_stress -m real_server; \
		code=$$?; $(COMPOSE) down -v; exit $$code

# test is the fast suite; test-integration and test-stress run apart and must pass before a release
test: test-unit

update-lockfile:
	$(UV) lock --project . --upgrade

publish:
	$(UV) publish --project . --trusted-publishing always $(PUBLISH_FLAGS) dist/*

# local figures, about a minute; not part of the tests
benchmark: install
	$(UV) run --project . python tests_benchmark/load.py

clean:
	rm -rf dist .cache

.PHONY: all install build lint lint-fix test test-unit test-integration test-stress test-stress-attack test-stress-postgres update-lockfile publish clean benchmark
